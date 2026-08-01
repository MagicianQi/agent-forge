import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { extractMentions } from "@agentforge/core";
import type {
  AcceptanceCriterionResult, AcceptanceReviewSnapshot, Activity, Agent, AgentConversationTurn, AgentCreateInput, AgentHistoryStats, AgentPermanentDeleteResult, AgentProvider, AgentSessionDetail, AgentSessionEventsPage, AgentSessionsPage, AgentSessionSummary, AgentTestResult, AgentUpdateInput, ChatMentionDelivery, ChatMessage, ChatMessageAuthorType, ChatMessageStatus, ChatParticipant, ChatRoom, ChatToolCall, Comment, ExecutionRunDetail, ExecutionRunEventsPage, ExecutionRunSummary, Issue, IssueAcceptanceDetail, IssueCreateInput, MainAgentMessage, MainAgentToolCall, MainAgentToolName, MainAgentWorkspace, OrchestrationNode, OrchestrationNodeStatus, OrchestrationNodeType, OrchestrationRun, OrchestrationRunStatus, OrchestrationWorkspace, PrimaryAgentConfig, PrimaryAgentConfigInput,
  IssueDetail, IssueReview, IssueReviewResult, IssueStatus, IssueUpdateInput, Overview, Project, ProjectCreateInput,
  GitOperation, PermanentDeleteResult, ProjectActiveWork, ProjectDetail, ProjectUpdateInput, Task, TaskEvent, TaskGitCommit, TaskStatus, Workspace,
} from "@agentforge/shared";
import { MAX_AGENT_CONTEXT_WINDOW } from "@agentforge/shared";
import * as schema from "./schema.js";
import { migrations } from "./migrations.js";
import { buildAgentTranscript } from "./transcript.js";
import { buildIssueAcceptance, normalizeAcceptanceCriteria } from "./acceptance.js";

type Row = Record<string, any>;
type Db = Database.Database;
type AgentGreetingRow = Row & { id: string; agent_id: string; prompt: string; response: string | null; error: string | null; ok: number; duration_ms: number; created_at: string };

export class NotFoundError extends Error {}
export class ConflictError extends Error {}

export function dataDir(): string {
  return process.env.AGENTFORGE_DIR || join(homedir(), ".agentforge");
}

export function databasePath(): string {
  return join(dataDir(), "agentforge.db");
}

export function workspacesRoot(): string {
  return join(dataDir(), "workspaces");
}

export function worktreesRoot(): string {
  return join(dataDir(), "worktrees");
}

export function timestamp(): string {
  return new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value === "") return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function validatedAcceptanceCriteria(value: unknown) {
  const criteria = normalizeAcceptanceCriteria(value);
  if (new Set(criteria.map((criterion) => criterion.text)).size !== criteria.length) throw new ConflictError("验收标准不能重复");
  return criteria;
}

function hasMigrationTable(path: string): boolean {
  if (!existsSync(path) || statSync(path).size === 0) return false;
  const probe = new Database(path, { readonly: true });
  try {
    return Boolean(probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get());
  } finally { probe.close(); }
}

export function backupDatabase(path = databasePath()): string | null {
  if (!existsSync(path) || statSync(path).size === 0) return null;
  const suffix = new Date().toISOString().replace(/[:.]/g, "-");
  const target = `${path}.backup-${suffix}`;
  copyFileSync(path, target);
  return target;
}

export interface OpenDatabaseOptions { path?: string; backupBeforeBaseline?: boolean; seed?: boolean }

export class AgentForgeRepository {
  readonly sqlite: Db;
  readonly orm: BetterSQLite3Database<typeof schema>;
  readonly path: string;
  backupPath: string | null = null;
  readonly dataRoot: string;

  constructor(options: OpenDatabaseOptions = {}) {
    this.path = options.path ?? databasePath();
    this.dataRoot = this.path === ":memory:" ? dataDir() : dirname(this.path);
    if (this.path !== ":memory:") {
      mkdirSync(dirname(this.path), { recursive: true });
      mkdirSync(join(this.dataRoot, "workspaces"), { recursive: true });
      mkdirSync(join(this.dataRoot, "worktrees"), { recursive: true });
      if ((options.backupBeforeBaseline ?? true) && existsSync(this.path) && !hasMigrationTable(this.path)) {
        this.backupPath = backupDatabase(this.path);
      }
    }
    this.sqlite = new Database(this.path);
    this.sqlite.pragma("journal_mode = WAL");
    this.sqlite.pragma("foreign_keys = ON");
    this.sqlite.pragma("busy_timeout = 5000");
    this.orm = drizzle(this.sqlite, { schema });
    this.migrate();
    this.backfillQuotas();
    if (options.seed ?? true) this.ensureDefaultWorkspace();
  }

  close(): void { this.sqlite.close(); }
  managedWorkspacesRoot(): string { return join(this.dataRoot, "workspaces"); }
  managedWorktreesRoot(): string { return join(this.dataRoot, "worktrees"); }
  getRuntimeCache<T>(key: string): T | null {
    const row = this.sqlite.prepare("SELECT value FROM runtime_cache WHERE key=?").get(key) as Row | undefined;
    return row ? parseJson<T | null>(row.value, null) : null;
  }
  setRuntimeCache(key: string, value: unknown): void {
    this.sqlite.prepare("INSERT INTO runtime_cache (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(key, JSON.stringify(value), timestamp());
  }

  migrate(): void {
    this.sqlite.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at DATETIME NOT NULL DEFAULT (datetime('now')))");
    const applied = new Set((this.sqlite.prepare("SELECT version FROM schema_migrations").all() as Row[]).map((row) => Number(row.version)));
    const apply = this.sqlite.transaction((version: number, name: string, sql: string) => {
      this.sqlite.exec(sql);
      this.sqlite.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(version, name);
    });
    for (const migration of migrations) if (!applied.has(migration.version)) apply(migration.version, migration.name, migration.sql);
  }

  private backfillQuotas(): void {
    const missing = this.sqlite.prepare("SELECT id FROM agent WHERE id NOT IN (SELECT agent_id FROM agent_quota)").all() as Row[];
    const insert = this.sqlite.prepare("INSERT INTO agent_quota (id, agent_id, plan_type, quota_limit, quota_used, updated_at) VALUES (?, ?, 'unlimited', NULL, 0, ?)");
    const run = this.sqlite.transaction(() => { for (const row of missing) insert.run(crypto.randomUUID(), row.id, timestamp()); });
    run();
  }

  ensureDefaultWorkspace(): Workspace {
    const existing = this.sqlite.prepare("SELECT * FROM workspace ORDER BY created_at LIMIT 1").get() as Row | undefined;
    if (existing) {
      this.ensureChatLobby(existing.id);
      return mapWorkspace(existing);
    }
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO workspace (id, name, description, created_at) VALUES (?, 'AgentForge', '本地 Agent 工作区', ?)").run(id, timestamp());
    this.ensureChatLobby(id);
    return this.getWorkspace(id);
  }

  listWorkspaces(): Workspace[] {
    return (this.sqlite.prepare("SELECT * FROM workspace ORDER BY created_at").all() as Row[]).map(mapWorkspace);
  }

  getWorkspace(id: string): Workspace {
    const row = this.sqlite.prepare("SELECT * FROM workspace WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("工作区不存在");
    return mapWorkspace(row);
  }

  listProjects(workspaceId: string, deleted = false): Project[] {
    const issueVisibility = deleted ? "i.deleted_at IS NOT NULL" : "i.deleted_at IS NULL";
    const rows = this.sqlite.prepare(`SELECT p.*, COUNT(CASE WHEN ${issueVisibility} THEN i.id END) issue_count, SUM(CASE WHEN ${issueVisibility} AND i.status = 'done' THEN 1 ELSE 0 END) completed_count FROM project p LEFT JOIN issue i ON i.project_id = p.id WHERE p.workspace_id = ? AND p.deleted_at IS ${deleted ? "NOT NULL" : "NULL"} GROUP BY p.id ORDER BY ${deleted ? "p.deleted_at" : "p.created_at"} DESC`).all(workspaceId) as Row[];
    return rows.map(mapProject);
  }

  createProject(input: ProjectCreateInput): Project {
    this.getWorkspace(input.workspaceId);
    const title = input.title?.trim();
    if (!title) throw new ConflictError("请填写项目名称");
    const id = crypto.randomUUID();
    const sourcePath = this.normalizeProjectSourcePath(input.sourcePath);
    const now = timestamp();
    this.sqlite.prepare("INSERT INTO project (id, workspace_id, title, description, source_path, repository_mode, base_branch, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?)").run(id, input.workspaceId, title, input.description?.trim() || null, sourcePath, sourcePath ? "loaded" : null, null, now);
    this.ensureProjectChatRoom(id);
    this.logActivity(input.workspaceId, null, "system", "web", "project.created", { projectId: id });
    return this.getProject(id);
  }

  createGitProject(input: { workspaceId: string; title: string; description?: string; sourcePath: string; repositoryMode: "managed" | "loaded"; baseBranch: string }): Project {
    this.getWorkspace(input.workspaceId);
    const duplicate = this.sqlite.prepare("SELECT 1 FROM project WHERE workspace_id=? AND deleted_at IS NULL AND source_path=?").get(input.workspaceId, input.sourcePath);
    if (duplicate) throw new ConflictError("该 Git 仓库已经绑定到当前项目");
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO project (id, workspace_id, title, description, source_path, repository_mode, base_branch, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?)").run(id, input.workspaceId, input.title.trim(), input.description?.trim() || null, input.sourcePath, input.repositoryMode, input.baseBranch, timestamp());
    this.ensureProjectChatRoom(id);
    this.logActivity(input.workspaceId, null, "system", "web", "project.created", { projectId: id, repositoryMode: input.repositoryMode, baseBranch: input.baseBranch });
    return this.getProject(id);
  }

  getProject(id: string): Project {
    const row = this.sqlite.prepare(`SELECT p.*, COUNT(CASE WHEN (p.deleted_at IS NULL AND i.deleted_at IS NULL) OR (p.deleted_at IS NOT NULL AND i.deleted_at IS NOT NULL) THEN i.id END) issue_count, SUM(CASE WHEN ((p.deleted_at IS NULL AND i.deleted_at IS NULL) OR (p.deleted_at IS NOT NULL AND i.deleted_at IS NOT NULL)) AND i.status = 'done' THEN 1 ELSE 0 END) completed_count FROM project p LEFT JOIN issue i ON i.project_id = p.id WHERE p.id = ? GROUP BY p.id`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("项目不存在");
    return mapProject(row);
  }

  getProjectDetail(id: string): ProjectDetail {
    const project = this.getProject(id);
    const issues = this.listIssues(project.workspaceId, { projectId: id, deleted: Boolean(project.deletedAt) });
    const statusCounts = Object.fromEntries(["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled"].map((status) => [status, 0])) as Record<IssueStatus, number>;
    for (const issue of issues) statusCounts[issue.status] += 1;
    const deliverableIssues = issues.filter((issue) => issue.status !== "cancelled");
    const completed = deliverableIssues.filter((issue) => issue.status === "done").length;
    const activeTaskCount = Number((this.sqlite.prepare("SELECT COUNT(*) value FROM task t JOIN issue i ON i.id=t.issue_id WHERE i.project_id=? AND t.deleted_at IS NULL AND i.deleted_at IS NULL AND t.status IN ('queued','dispatched','running')").get(id) as Row).value);
    return {
      project,
      issues,
      statusCounts,
      progressPercent: deliverableIssues.length ? Math.round(completed / deliverableIssues.length * 100) : 0,
      activeTaskCount,
    };
  }

  updateProject(id: string, input: ProjectUpdateInput): Project {
    const current = this.getProject(id);
    if (current.deletedAt) throw new ConflictError("已删除项目不能编辑");
    if (input.sourcePath !== undefined && input.sourcePath !== current.sourcePath) throw new ConflictError("项目创建后不能修改 Git 仓库目录");
    this.sqlite.prepare("UPDATE project SET title = ?, description = ?, status = ? WHERE id = ?").run(input.title?.trim() ?? current.title, input.description === undefined ? current.description : input.description, input.status ?? current.status, id);
    if (input.title?.trim()) this.sqlite.prepare("UPDATE chat_room SET title=? WHERE project_id=?").run(input.title.trim(), id);
    this.logActivity(current.workspaceId, null, "system", "web", "project.updated", { projectId: id });
    return this.getProject(id);
  }

  deleteProject(id: string): Project {
    const project = this.getProject(id);
    if (project.deletedAt) throw new ConflictError("项目已删除");
    if (this.projectActiveTaskCount(id)) throw new ConflictError("项目仍有排队或执行中的 Task，请先取消或等待结束");
    const batch = crypto.randomUUID();
    const now = timestamp();
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE project SET deleted_at=?, delete_batch_id=?, deleted_by_type='project' WHERE id=?").run(now, batch, id);
      this.sqlite.prepare("UPDATE issue SET deleted_at=?, delete_batch_id=?, deleted_by_type='project', updated_at=? WHERE project_id=? AND deleted_at IS NULL").run(now, batch, now, id);
      this.sqlite.prepare("UPDATE task SET deleted_at=?, delete_batch_id=?, deleted_by_type='project' WHERE issue_id IN (SELECT id FROM issue WHERE project_id=? AND delete_batch_id=?) AND deleted_at IS NULL").run(now, batch, id, batch);
      this.sqlite.prepare("UPDATE chat_room SET archived_at=? WHERE project_id=?").run(now, id);
      this.insertActivity(project.workspaceId, null, "system", "web", "project.deleted", { projectId: id, batch });
    });
    run();
    return this.getProject(id);
  }

  restoreProject(id: string): Project {
    const project = this.getProject(id);
    if (!project.deletedAt) throw new ConflictError("项目未被删除");
    if (project.sourcePath && this.sqlite.prepare("SELECT 1 FROM project WHERE workspace_id=? AND deleted_at IS NULL AND source_path=? AND id!=?").get(project.workspaceId, project.sourcePath, id)) throw new ConflictError("该 Git 仓库已被另一个当前项目使用");
    const batch = (this.sqlite.prepare("SELECT delete_batch_id FROM project WHERE id=?").get(id) as Row).delete_batch_id;
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE project SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL WHERE id=?").run(id);
      this.sqlite.prepare("UPDATE issue SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL, updated_at=? WHERE project_id=? AND delete_batch_id=?").run(timestamp(), id, batch);
      this.sqlite.prepare("UPDATE task SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL WHERE delete_batch_id=? AND issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(batch, id);
      this.sqlite.prepare("UPDATE chat_room SET archived_at=NULL WHERE project_id=?").run(id);
      this.insertActivity(project.workspaceId, null, "system", "web", "project.restored", { projectId: id, batch });
    });
    run();
    return this.getProject(id);
  }

  permanentlyDeleteProjectRecord(id: string): PermanentDeleteResult {
    const project = this.getProject(id);
    if (!project.deletedAt) throw new ConflictError("请先删除项目，再执行彻底删除");
    const idPattern = `%${id}%`;
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET parent_issue_id=NULL WHERE parent_issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM issue_review WHERE issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task_git_commit WHERE task_id IN (SELECT t.id FROM task t JOIN issue i ON i.id=t.issue_id WHERE i.project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task_event WHERE task_id IN (SELECT t.id FROM task t JOIN issue i ON i.id=t.issue_id WHERE i.project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM git_operation WHERE project_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task WHERE issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM comment WHERE issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM issue_subscriber WHERE issue_id IN (SELECT id FROM issue WHERE project_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM activity_log WHERE issue_id IN (SELECT id FROM issue WHERE project_id=?) OR metadata LIKE ?").run(id, idPattern);
      this.sqlite.prepare("DELETE FROM issue WHERE project_id=?").run(id);
      this.sqlite.prepare("DELETE FROM project WHERE id=?").run(id);
      this.insertActivity(project.workspaceId, null, "system", "web", "project.permanently_deleted", { projectTitle: project.title });
    });
    run();
    return { id, permanentlyDeleted: true, removedWorktreeCount: 0 };
  }

  projectActiveTaskCount(id: string): number {
    return Number((this.sqlite.prepare("SELECT COUNT(*) value FROM task t JOIN issue i ON i.id=t.issue_id WHERE i.project_id=? AND t.deleted_at IS NULL AND t.status IN ('queued','dispatched','running')").get(id) as Row).value);
  }

  ensureChatLobby(workspaceId: string): ChatRoom {
    const existing = this.sqlite.prepare("SELECT * FROM chat_room WHERE workspace_id=? AND kind='lobby' LIMIT 1").get(workspaceId) as Row | undefined;
    if (existing) return this.mapChatRoom(existing);
    this.getWorkspace(workspaceId);
    const id = `lobby-${workspaceId}`;
    this.sqlite.prepare("INSERT INTO chat_room (id,workspace_id,kind,title,created_at) VALUES (?,?,'lobby','工作区大厅',?)").run(id, workspaceId, timestamp());
    return this.getChatRoom(id);
  }

  ensureProjectChatRoom(projectId: string): ChatRoom {
    const existing = this.sqlite.prepare("SELECT * FROM chat_room WHERE project_id=? LIMIT 1").get(projectId) as Row | undefined;
    if (existing) return this.mapChatRoom(existing);
    const project = this.getProject(projectId);
    const id = `project-${projectId}`;
    this.sqlite.prepare("INSERT INTO chat_room (id,workspace_id,project_id,kind,title,archived_at,created_at) VALUES (?,?,?,'project',?,?,?)").run(id, project.workspaceId, projectId, project.title, project.deletedAt, timestamp());
    return this.getChatRoom(id);
  }

  listChatRooms(workspaceId: string): ChatRoom[] {
    this.getWorkspace(workspaceId);
    this.ensureChatLobby(workspaceId);
    for (const project of this.listProjects(workspaceId)) this.ensureProjectChatRoom(project.id);
    const rows = this.sqlite.prepare(`SELECT r.*,p.title project_title,p.source_path,p.base_branch,
      (SELECT COUNT(*) FROM chat_participant cp WHERE cp.room_id=r.id AND cp.removed_at IS NULL) participant_count,
      (SELECT MAX(created_at) FROM chat_message cm WHERE cm.room_id=r.id) last_message_at
      FROM chat_room r LEFT JOIN project p ON p.id=r.project_id
      WHERE r.workspace_id=? ORDER BY r.kind='lobby' DESC, r.archived_at IS NOT NULL, COALESCE(last_message_at,r.created_at) DESC`).all(workspaceId) as Row[];
    return rows.map((row) => this.mapChatRoom(row));
  }

  getChatRoom(id: string): ChatRoom {
    const row = this.sqlite.prepare(`SELECT r.*,p.title project_title,p.source_path,p.base_branch,
      (SELECT COUNT(*) FROM chat_participant cp WHERE cp.room_id=r.id AND cp.removed_at IS NULL) participant_count,
      (SELECT MAX(created_at) FROM chat_message cm WHERE cm.room_id=r.id) last_message_at
      FROM chat_room r LEFT JOIN project p ON p.id=r.project_id WHERE r.id=?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("聊天室不存在");
    return this.mapChatRoom(row);
  }

  listChatParticipants(roomId: string): ChatParticipant[] {
    const room = this.getChatRoom(roomId);
    if (room.kind === "lobby") {
      const agents = this.listAgents(room.workspaceId).filter((agent) => !agent.deletedAt && agent.status !== "offline");
      return agents.map((agent) => ({ roomId, agentId: agent.id, joinedAt: agent.createdAt, removedAt: null, agent }));
    }
    const rows = this.sqlite.prepare("SELECT * FROM chat_participant WHERE room_id=? AND removed_at IS NULL ORDER BY joined_at,agent_id").all(roomId) as Row[];
    return rows.map((row) => ({ roomId, agentId: row.agent_id, joinedAt: row.joined_at, removedAt: null, agent: this.getAgent(row.agent_id) }));
  }

  addChatParticipant(roomId: string, agentId: string): ChatParticipant {
    const room = this.getChatRoom(roomId);
    if (room.archivedAt) throw new ConflictError("已归档聊天室不能修改成员");
    const agent = this.getAgent(agentId);
    if (agent.workspaceId !== room.workspaceId || agent.deletedAt) throw new ConflictError("只能添加当前工作区的可用 Agent");
    const now = timestamp();
    this.sqlite.prepare("INSERT INTO chat_participant (room_id,agent_id,joined_at,removed_at) VALUES (?,?,?,NULL) ON CONFLICT(room_id,agent_id) DO UPDATE SET joined_at=excluded.joined_at,removed_at=NULL").run(roomId, agentId, now);
    return { roomId, agentId, joinedAt: now, removedAt: null, agent };
  }

  removeChatParticipant(roomId: string, agentId: string): void {
    const room = this.getChatRoom(roomId);
    if (room.kind === "lobby") throw new ConflictError("工作区大厅自动包含所有 Agent");
    if (room.archivedAt) throw new ConflictError("已归档聊天室不能修改成员");
    const active = this.sqlite.prepare(`SELECT 1 FROM task t JOIN issue i ON i.id=t.issue_id
      WHERE i.project_id=? AND t.agent_id=? AND t.status IN ('queued','dispatched','running') AND t.deleted_at IS NULL LIMIT 1`).get(room.projectId, agentId);
    if (active) throw new ConflictError("该 Agent 正在此项目工作，暂不能移出聊天室");
    this.sqlite.prepare("UPDATE chat_participant SET removed_at=? WHERE room_id=? AND agent_id=? AND removed_at IS NULL").run(timestamp(), roomId, agentId);
  }

  ensureProjectChatParticipant(projectId: string, agentId: string): ChatParticipant {
    return this.addChatParticipant(this.ensureProjectChatRoom(projectId).id, agentId);
  }

  listChatMessages(roomId: string, limit = 50, before?: number): ChatMessage[] {
    this.getChatRoom(roomId);
    const rows = this.sqlite.prepare(`SELECT * FROM chat_message WHERE room_id=? ${before ? "AND sequence < ?" : ""}
      ORDER BY sequence DESC LIMIT ?`).all(...(before ? [roomId, before, Math.min(100, Math.max(1, limit))] : [roomId, Math.min(100, Math.max(1, limit))])) as Row[];
    return rows.reverse().map((row) => this.mapChatMessage(row));
  }

  searchChatHistory(roomId: string, search: string, limit = 30): ChatMessage[] {
    this.getChatRoom(roomId);
    const value = search.trim();
    if (!value) return [];
    const rows = this.sqlite.prepare("SELECT * FROM chat_message WHERE room_id=? AND content LIKE ? ORDER BY sequence DESC LIMIT ?").all(roomId, `%${value}%`, Math.min(100, Math.max(1, limit))) as Row[];
    return rows.map((row) => this.mapChatMessage(row));
  }

  getChatMessage(id: string): ChatMessage {
    const row = this.sqlite.prepare("SELECT * FROM chat_message WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("聊天消息不存在");
    return this.mapChatMessage(row);
  }

  createChatMessage(input: {
    roomId: string; authorType: ChatMessageAuthorType; authorAgentId?: string | null; content: string;
    status?: ChatMessageStatus; replyToId?: string | null; rootMessageId?: string | null;
    issueId?: string | null; taskId?: string | null; metadata?: Record<string, unknown>;
  }): ChatMessage {
    const room = this.getChatRoom(input.roomId);
    if (room.archivedAt && input.authorType !== "system") throw new ConflictError("已归档聊天室为只读");
    if (!input.content.trim()) throw new ConflictError("消息内容不能为空");
    if (input.authorAgentId) {
      const participantIds = new Set(this.listChatParticipants(room.id).map((entry) => entry.agentId));
      if (!participantIds.has(input.authorAgentId)) throw new ConflictError("Agent 不是该聊天室成员");
    }
    const reply = input.replyToId ? this.getChatMessage(input.replyToId) : null;
    if (reply && reply.roomId !== room.id) throw new ConflictError("不能回复其他聊天室的消息");
    const id = crypto.randomUUID();
    const now = timestamp();
    const run = this.sqlite.transaction(() => {
      const sequence = Number((this.sqlite.prepare("SELECT COALESCE(MAX(sequence),0)+1 value FROM chat_message WHERE room_id=?").get(room.id) as Row).value);
      const root = input.rootMessageId ?? reply?.rootMessageId ?? id;
      this.sqlite.prepare(`INSERT INTO chat_message
        (id,room_id,sequence,author_type,author_agent_id,content,status,reply_to_id,root_message_id,issue_id,task_id,metadata_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, room.id, sequence, input.authorType, input.authorAgentId ?? null, input.content.trim(), input.status ?? "completed", reply?.id ?? null, root, input.issueId ?? reply?.issueId ?? null, input.taskId ?? null, JSON.stringify(input.metadata ?? {}), now, now);
    });
    run();
    return this.getChatMessage(id);
  }

  copyMainAgentToolCallsToChatMessage(mainAgentMessageId: string, chatMessageId: string): ChatToolCall[] {
    const source = this.getMainAgentMessage(mainAgentMessageId);
    this.getChatMessage(chatMessageId);
    const tools = source.tools;
    if (!tools.length) return [];
    const insert = this.sqlite.prepare("INSERT INTO chat_tool_call (id,message_id,name,arguments_json,result_json,status,created_at,completed_at) VALUES (?,?,?,?,?,?,?,?)");
    const run = this.sqlite.transaction(() => {
      for (const tool of tools) {
        insert.run(crypto.randomUUID(), chatMessageId, tool.name, JSON.stringify(tool.arguments), JSON.stringify(tool.result ?? null), tool.status, tool.createdAt, tool.completedAt);
      }
    });
    run();
    return this.getChatMessage(chatMessageId).tools;
  }

  updateChatMessage(id: string, input: { content?: string; status?: ChatMessageStatus; metadata?: Record<string, unknown> }): ChatMessage {
    const current = this.getChatMessage(id);
    this.sqlite.prepare("UPDATE chat_message SET content=?,status=?,metadata_json=?,updated_at=? WHERE id=?").run(input.content ?? current.content, input.status ?? current.status, JSON.stringify(input.metadata ?? current.metadata), timestamp(), id);
    return this.getChatMessage(id);
  }

  queueChatMentions(messageId: string, agentIds: string[], hopCount = 0): ChatMentionDelivery[] {
    const message = this.getChatMessage(messageId);
    const unique = [...new Set(agentIds)].slice(0, 3);
    if (!unique.length) return [];
    const participantIds = new Set(this.listChatParticipants(message.roomId).map((entry) => entry.agentId));
    const run = this.sqlite.transaction(() => {
      unique.forEach((agentId, position) => {
        const agent = this.getAgent(agentId);
        if (!participantIds.has(agentId) || agent.deletedAt || agent.status === "offline") throw new ConflictError(`${agent.name} 不是该聊天室的可用成员`);
        if (message.authorAgentId === agentId) throw new ConflictError("Agent 不能 @ 自己");
        this.sqlite.prepare("INSERT INTO chat_mention (id,message_id,agent_id,position,status,hop_count,created_at,updated_at) VALUES (?,?,?,?,'queued',?,?,?)").run(crypto.randomUUID(), messageId, agentId, position, hopCount, timestamp(), timestamp());
      });
      this.sqlite.prepare("UPDATE chat_message SET status='queued',updated_at=? WHERE id=?").run(timestamp(), messageId);
    });
    run();
    return this.getChatMessage(messageId).mentions;
  }

  claimNextChatMention(): ChatMentionDelivery | null {
    const row = this.sqlite.prepare(`SELECT cm.* FROM chat_mention cm
      JOIN chat_message m ON m.id=cm.message_id
      JOIN agent a ON a.id=cm.agent_id
      WHERE cm.status='queued' AND a.deleted_at IS NULL AND a.status!='offline'
        AND NOT EXISTS (SELECT 1 FROM chat_mention prior WHERE prior.message_id=cm.message_id AND prior.position<cm.position AND prior.status IN ('queued','running'))
        AND NOT EXISTS (SELECT 1 FROM chat_mention running JOIN chat_message rm ON rm.id=running.message_id WHERE running.status='running' AND rm.root_message_id=m.root_message_id)
      ORDER BY cm.created_at,cm.position LIMIT 1`).get() as Row | undefined;
    if (!row) return null;
    const changed = this.sqlite.prepare("UPDATE chat_mention SET status='running',updated_at=? WHERE id=? AND status='queued'").run(timestamp(), row.id);
    if (!changed.changes) return null;
    this.sqlite.prepare("UPDATE chat_message SET status='running',updated_at=? WHERE id=?").run(timestamp(), row.message_id);
    return this.getChatMention(row.id);
  }

  getChatMention(id: string): ChatMentionDelivery {
    const row = this.sqlite.prepare("SELECT * FROM chat_mention WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Agent mention 不存在");
    return this.mapChatMention(row);
  }

  completeChatMention(id: string, responseMessageId: string | null, error: string | null = null): ChatMentionDelivery {
    const current = this.getChatMention(id);
    this.sqlite.prepare("UPDATE chat_mention SET status=?,response_message_id=?,error=?,updated_at=? WHERE id=?").run(error ? "failed" : "completed", responseMessageId, error, timestamp(), id);
    const pending = this.sqlite.prepare("SELECT 1 FROM chat_mention WHERE message_id=? AND status IN ('queued','running') LIMIT 1").get(current.messageId);
    this.sqlite.prepare("UPDATE chat_message SET status=?,updated_at=? WHERE id=?").run(pending ? "running" : error ? "failed" : "completed", timestamp(), current.messageId);
    return this.getChatMention(id);
  }

  requeueChatMention(id: string): void {
    const current = this.getChatMention(id);
    this.sqlite.prepare("UPDATE chat_mention SET status='queued',updated_at=? WHERE id=?").run(timestamp(), id);
    this.sqlite.prepare("UPDATE chat_message SET status='queued',updated_at=? WHERE id=?").run(timestamp(), current.messageId);
  }

  retryChatMessage(messageId: string): ChatMessage {
    const message = this.getChatMessage(messageId);
    const failed = message.mentions.filter((mention) => mention.status === "failed").map((mention) => mention.agentId).filter(Boolean);
    if (!failed.length) throw new ConflictError("该消息没有可重试的失败 Agent");
    const retry = this.createChatMessage({ roomId: message.roomId, authorType: "system", content: "正在重试失败的 Agent 回复。", replyToId: message.id, rootMessageId: message.rootMessageId, issueId: message.issueId, metadata: { retryOf: message.id } });
    this.queueChatMentions(retry.id, failed, Math.max(0, ...message.mentions.map((mention) => mention.hopCount)));
    return this.getChatMessage(retry.id);
  }

  getChatAgentState(roomId: string, agentId: string): { providerSessionId: string | null; lastSeenSequence: number; memorySummary: string | null } {
    const row = this.sqlite.prepare("SELECT * FROM chat_agent_state WHERE room_id=? AND agent_id=?").get(roomId, agentId) as Row | undefined;
    return row ? { providerSessionId: row.provider_session_id ?? null, lastSeenSequence: Number(row.last_seen_sequence), memorySummary: row.memory_summary ?? null } : { providerSessionId: null, lastSeenSequence: 0, memorySummary: null };
  }

  saveChatAgentState(roomId: string, agentId: string, state: { providerSessionId: string | null; lastSeenSequence: number; memorySummary: string | null }): void {
    this.sqlite.prepare(`INSERT INTO chat_agent_state (room_id,agent_id,provider_session_id,last_seen_sequence,memory_summary,updated_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(room_id,agent_id) DO UPDATE SET provider_session_id=excluded.provider_session_id,last_seen_sequence=excluded.last_seen_sequence,memory_summary=excluded.memory_summary,updated_at=excluded.updated_at`)
      .run(roomId, agentId, state.providerSessionId, state.lastSeenSequence, state.memorySummary, timestamp());
  }

  updateChatRoomMode(roomId: string, mode: string, state?: Record<string, unknown>): ChatRoom {
    this.getChatRoom(roomId);
    this.sqlite.prepare("UPDATE chat_room SET mode=?,mode_state=? WHERE id=?").run(mode, JSON.stringify(state ?? {}), roomId);
    return this.getChatRoom(roomId);
  }

  getProjectContext(projectId: string): { compressedSummary: string; messageCount: number } {
    const row = this.sqlite.prepare("SELECT compressed_summary, message_count FROM project_context WHERE project_id=?").get(projectId) as Row | undefined;
    return row ? { compressedSummary: row.compressed_summary, messageCount: Number(row.message_count) } : { compressedSummary: "", messageCount: 0 };
  }

  saveProjectContext(projectId: string, summary: string, count: number): void {
    this.sqlite.prepare(`INSERT INTO project_context (project_id,compressed_summary,message_count,updated_at)
      VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET compressed_summary=excluded.compressed_summary,message_count=excluded.message_count,updated_at=excluded.updated_at`)
      .run(projectId, summary, count, timestamp());
  }

  createChatToolCall(messageId: string, name: ChatToolCall["name"], args: Record<string, unknown>, status: ChatToolCall["status"] = "running"): ChatToolCall {
    this.getChatMessage(messageId);
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO chat_tool_call (id,message_id,name,arguments_json,status,created_at) VALUES (?,?,?,?,?,?)").run(id, messageId, name, JSON.stringify(args), status, timestamp());
    return this.getChatToolCall(id);
  }

  completeChatToolCall(id: string, result: unknown, failed = false): ChatToolCall {
    this.sqlite.prepare("UPDATE chat_tool_call SET result_json=?,status=?,completed_at=? WHERE id=?").run(JSON.stringify(result ?? null), failed ? "failed" : "completed", timestamp(), id);
    return this.getChatToolCall(id);
  }

  cancelChatToolCall(id: string): ChatToolCall {
    const current = this.getChatToolCall(id);
    if (current.status !== "awaiting_confirmation") throw new ConflictError("该操作已处理");
    this.sqlite.prepare("UPDATE chat_tool_call SET status='cancelled',result_json=?,completed_at=? WHERE id=?").run(JSON.stringify({ cancelled: true }), timestamp(), id);
    return this.getChatToolCall(id);
  }

  recoverChatMentions(): number {
    const result = this.sqlite.prepare("UPDATE chat_mention SET status='queued',updated_at=? WHERE status='running'").run(timestamp());
    this.sqlite.prepare("UPDATE chat_message SET status='queued',updated_at=? WHERE status='running' AND EXISTS (SELECT 1 FROM chat_mention WHERE message_id=chat_message.id AND status='queued')").run(timestamp());
    return result.changes;
  }

  completeChatTaskConversation(taskId: string, content: string, failed = false): ChatMessage[] {
    const task = this.getTask(taskId, true);
    const rows = this.sqlite.prepare(`SELECT * FROM chat_message
      WHERE task_id=? AND author_type='system' AND json_extract(metadata_json,'$.delivery')='active_task'
        AND NOT EXISTS (SELECT 1 FROM chat_message response WHERE response.reply_to_id=chat_message.reply_to_id AND response.author_agent_id=? AND json_extract(response.metadata_json,'$.taskResultFor')=?)
      ORDER BY sequence`).all(taskId, task.agentId, taskId) as Row[];
    return rows.map((delivery) => {
      const source = this.getChatMessage(delivery.reply_to_id);
      return this.createChatMessage({
        roomId: delivery.room_id,
        authorType: "agent",
        authorAgentId: task.agentId,
        content,
        status: failed ? "failed" : "completed",
        replyToId: source.id,
        rootMessageId: source.rootMessageId,
        issueId: task.issueId,
        taskId,
        metadata: { taskResultFor: taskId },
      });
    });
  }

  getChatToolCall(id: string): ChatToolCall {
    const row = this.sqlite.prepare("SELECT * FROM chat_tool_call WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("聊天室工具记录不存在");
    return mapChatToolCall(row);
  }

  private mapChatRoom(row: Row): ChatRoom {
    return {
      id: row.id, workspaceId: row.workspace_id, projectId: row.project_id ?? null, kind: row.kind, title: row.title,
      archivedAt: row.archived_at ?? null, createdAt: row.created_at, participantCount: Number(row.participant_count ?? 0),
      lastMessageAt: row.last_message_at ?? null,
      mode: row.mode as ChatRoom["mode"],
      modeState: JSON.parse(row.mode_state ?? "{}") as Record<string, unknown>,
      project: row.project_id ? { id: row.project_id, title: row.project_title ?? row.title, sourcePath: row.source_path ?? null, baseBranch: row.base_branch ?? null } : null,
    };
  }

  private mapChatMessage(row: Row): ChatMessage {
    const agent = row.author_agent_id ? this.getAgent(row.author_agent_id) : null;
    const mentions = (this.sqlite.prepare("SELECT * FROM chat_mention WHERE message_id=? ORDER BY position").all(row.id) as Row[]).map((mention) => this.mapChatMention(mention));
    const tools = (this.sqlite.prepare("SELECT * FROM chat_tool_call WHERE message_id=? ORDER BY created_at,rowid").all(row.id) as Row[]).map(mapChatToolCall);
    return {
      id: row.id, roomId: row.room_id, sequence: Number(row.sequence), authorType: row.author_type, authorAgentId: row.author_agent_id ?? null,
      authorName: row.author_type === "user" ? "你" : row.author_type === "system" ? "AgentForge" : agent?.name ?? "已删除 Agent",
      content: row.content, status: row.status, replyToId: row.reply_to_id ?? null, rootMessageId: row.root_message_id,
      issueId: row.issue_id ?? null, taskId: row.task_id ?? null,
      context: { projectId: (parseJson(row.metadata_json, {}) as Record<string, unknown>).projectId as string ?? null, issueId: row.issue_id ?? null, taskId: row.task_id ?? null },
      metadata: parseJson(row.metadata_json, {}), createdAt: row.created_at, updatedAt: row.updated_at,
      mentions, tools,
    };
  }

  private mapChatMention(row: Row): ChatMentionDelivery {
    let agent: Agent | null = null;
    if (row.agent_id) {
      try { agent = this.getAgent(row.agent_id); } catch { agent = null; }
    }
    return {
      id: row.id, messageId: row.message_id, agentId: row.agent_id ?? "", position: Number(row.position), status: row.status,
      responseMessageId: row.response_message_id ?? null, error: row.error ?? null, hopCount: Number(row.hop_count ?? 0),
      createdAt: row.created_at, updatedAt: row.updated_at,
      agent: { id: row.agent_id ?? "", name: agent?.name ?? "已删除 Agent", provider: agent?.provider ?? "codex", status: agent?.status ?? "offline" },
    };
  }

  listAgents(workspaceId: string, deleted = false): Agent[] {
    const rows = this.sqlite.prepare(`SELECT a.*, q.plan_type, q.quota_limit, q.quota_used, COUNT(CASE WHEN t.deleted_at IS NULL AND t.status IN ('queued','dispatched','running') THEN 1 END) active_task_count FROM agent a LEFT JOIN agent_quota q ON q.agent_id = a.id LEFT JOIN task t ON t.agent_id = a.id WHERE a.workspace_id = ? AND a.deleted_at IS ${deleted ? "NOT NULL" : "NULL"} GROUP BY a.id ORDER BY ${deleted ? "a.deleted_at" : "a.created_at"} DESC`).all(workspaceId) as Row[];
    return rows.map(mapAgent);
  }

  getAgent(id: string): Agent {
    const row = this.sqlite.prepare(`SELECT a.*, q.plan_type, q.quota_limit, q.quota_used, COUNT(CASE WHEN t.deleted_at IS NULL AND t.status IN ('queued','dispatched','running') THEN 1 END) active_task_count FROM agent a LEFT JOIN agent_quota q ON q.agent_id = a.id LEFT JOIN task t ON t.agent_id = a.id WHERE a.id = ? GROUP BY a.id`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Agent 不存在");
    return mapAgent(row);
  }

  createAgent(input: AgentCreateInput): Agent {
    this.getWorkspace(input.workspaceId);
    const duplicate = this.sqlite.prepare("SELECT 1 FROM agent WHERE workspace_id = ? AND deleted_at IS NULL AND lower(name) = lower(?)").get(input.workspaceId, input.name.trim());
    if (duplicate) throw new ConflictError("当前工作区已存在同名 Agent");
    const id = crypto.randomUUID();
    const now = timestamp();
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO agent (id, workspace_id, name, provider, model, context_window, instructions, task_affinity, status, runtime_config, is_primary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, 0, ?)").run(id, input.workspaceId, input.name.trim(), input.provider, input.model.trim(), MAX_AGENT_CONTEXT_WINDOW, input.instructions?.trim() || null, input.taskAffinity?.trim() || null, JSON.stringify(defaultAgentRuntimeConfig(input.provider)), now);
      this.sqlite.prepare("INSERT INTO agent_quota (id, agent_id, plan_type, quota_limit, quota_used, updated_at) VALUES (?, ?, 'unlimited', NULL, 0, ?)").run(crypto.randomUUID(), id, now);
      const lobby = this.ensureChatLobby(input.workspaceId);
      this.sqlite.prepare("INSERT INTO chat_participant (room_id,agent_id,joined_at,removed_at) VALUES (?,?,?,NULL) ON CONFLICT(room_id,agent_id) DO UPDATE SET removed_at=NULL").run(lobby.id, id, now);
      this.insertActivity(input.workspaceId, null, "system", "web", "agent.created", { agentId: id });
    });
    run();
    if (input.isPrimary) this.setPrimaryAgent(input.workspaceId, id);
    return this.getAgent(id);
  }

  updateAgent(id: string, input: AgentUpdateInput): Agent {
    const current = this.getAgent(id);
    if (current.deletedAt) throw new ConflictError("已删除 Agent 不能编辑");
    const name = input.name?.trim() ?? current.name;
    const duplicate = this.sqlite.prepare("SELECT 1 FROM agent WHERE workspace_id = ? AND deleted_at IS NULL AND lower(name) = lower(?) AND id != ?").get(current.workspaceId, name, id);
    if (duplicate) throw new ConflictError("当前工作区已存在同名 Agent");
    const provider = input.provider ?? current.provider;
    const runtimeConfig = provider === current.provider ? current.runtimeConfig : defaultAgentRuntimeConfig(provider);
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE agent SET name=?, provider=?, model=?, context_window=?, instructions=?, task_affinity=?, runtime_config=? WHERE id=?").run(name, provider, input.model?.trim() ?? current.model, MAX_AGENT_CONTEXT_WINDOW, input.instructions === undefined ? current.instructions : input.instructions || null, input.taskAffinity === undefined ? current.taskAffinity : input.taskAffinity || null, JSON.stringify(runtimeConfig), id);
    });
    run();
    this.logActivity(current.workspaceId, null, "system", "web", "agent.updated", { agentId: id });
    return this.getAgent(id);
  }

  getPrimaryAgent(workspaceId: string): Agent | null {
    const row = this.sqlite.prepare(`SELECT a.*, q.plan_type, q.quota_limit, q.quota_used, 0 active_task_count FROM agent a LEFT JOIN agent_quota q ON q.agent_id=a.id WHERE a.workspace_id=? AND a.deleted_at IS NULL AND a.is_primary=1 LIMIT 1`).get(workspaceId) as Row | undefined;
    return row ? mapAgent(row) : null;
  }

  setPrimaryAgent(workspaceId: string, agentId: string): Agent {
    this.getWorkspace(workspaceId);
    const agent = this.getAgent(agentId);
    if (agent.workspaceId !== workspaceId || agent.deletedAt || agent.status === "offline") throw new ConflictError("只能选择当前工作区中可用的 Agent 作为主 Agent");
    const active = this.sqlite.prepare("SELECT 1 FROM orchestration_run WHERE workspace_id=? AND status IN ('planning','queued','running','paused','blocked') LIMIT 1").get(workspaceId);
    if (active) throw new ConflictError("当前工作区存在活动中的编排运行，请先完成或取消后再切换主 Agent");
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE agent SET is_primary=0 WHERE workspace_id=? AND deleted_at IS NULL").run(workspaceId);
      this.sqlite.prepare("UPDATE agent SET is_primary=1 WHERE id=?").run(agentId);
      this.sqlite.prepare("INSERT INTO primary_agent_config (agent_id) VALUES (?) ON CONFLICT(agent_id) DO NOTHING").run(agentId);
    });
    run();
    return this.getAgent(agentId);
  }

  getPrimaryAgentConfig(workspaceId: string): PrimaryAgentConfig | null {
    const agent = this.getPrimaryAgent(workspaceId);
    if (!agent) return null;
    this.sqlite.prepare("INSERT INTO primary_agent_config (agent_id) VALUES (?) ON CONFLICT(agent_id) DO NOTHING").run(agent.id);
    const row = this.sqlite.prepare("SELECT * FROM primary_agent_config WHERE agent_id=?").get(agent.id) as Row;
    return mapPrimaryAgentConfig(row);
  }

  savePrimaryAgentConfig(workspaceId: string, input: PrimaryAgentConfigInput): PrimaryAgentConfig {
    const agent = this.getPrimaryAgent(workspaceId);
    if (!agent) throw new ConflictError("请先配置主 Agent");
    const now = timestamp();
    this.sqlite.prepare(`INSERT INTO primary_agent_config (agent_id,system_context,skills_json,tools_json,discussion_json,planning_json,review_json,monitoring_json,version,updated_at)
      VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(agent_id) DO UPDATE SET system_context=excluded.system_context,skills_json=excluded.skills_json,tools_json=excluded.tools_json,discussion_json=excluded.discussion_json,planning_json=excluded.planning_json,review_json=excluded.review_json,monitoring_json=excluded.monitoring_json,version=primary_agent_config.version+1,updated_at=excluded.updated_at`).run(agent.id, input.systemContext, JSON.stringify(input.skills), JSON.stringify(input.tools), JSON.stringify(input.discussion), JSON.stringify(input.planning), JSON.stringify(input.review), JSON.stringify(input.monitoring), now);
    return this.getPrimaryAgentConfig(workspaceId)!;
  }

  getOrchestrationWorkspace(workspaceId: string): OrchestrationWorkspace {
    const primaryAgent = this.getPrimaryAgent(workspaceId);
    const config = this.getPrimaryAgentConfig(workspaceId);
    const activeRunRow = this.sqlite.prepare("SELECT * FROM orchestration_run WHERE workspace_id=? AND status IN ('planning','queued','running','paused','blocked') ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'planning' THEN 1 WHEN 'queued' THEN 2 WHEN 'paused' THEN 3 WHEN 'blocked' THEN 4 END, updated_at DESC LIMIT 1").get(workspaceId) as Row | undefined;
    const activeRun = activeRunRow ? this.mapOrchestrationRun(activeRunRow) : null;
    return { primaryAgent, config, activeRun, nodes: activeRun ? this.listOrchestrationNodes(activeRun.id) : [] };
  }

  createOrchestrationRun(workspaceId: string, sourceMessageId: string | null = null): OrchestrationRun {
    const agent = this.getPrimaryAgent(workspaceId);
    if (!agent) throw new ConflictError("请先配置主 Agent");
    const id = crypto.randomUUID();
    const now = timestamp();
    this.sqlite.prepare("INSERT INTO orchestration_run (id,workspace_id,primary_agent_id,source_message_id,status,phase,created_at,updated_at) VALUES (?,?,?,?,'planning','discussion',?,?)").run(id, workspaceId, agent.id, sourceMessageId, now, now);
    return this.getOrchestrationRun(id);
  }

  getOrchestrationRun(id: string): OrchestrationRun {
    const row = this.sqlite.prepare("SELECT * FROM orchestration_run WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("编排运行不存在");
    return this.mapOrchestrationRun(row);
  }

  listOrchestrationRuns(workspaceId: string): OrchestrationRun[] {
    return (this.sqlite.prepare("SELECT * FROM orchestration_run WHERE workspace_id=? ORDER BY updated_at DESC LIMIT 50").all(workspaceId) as Row[]).map((row) => this.mapOrchestrationRun(row));
  }

  controlOrchestrationRun(id: string, action: "pause" | "resume" | "cancel" | "advance"): OrchestrationRun {
    const current = this.getOrchestrationRun(id);
    if (action === "advance") {
      if (current.phase !== "discussion" || !["planning", "queued", "running", "paused", "blocked"].includes(current.status)) throw new ConflictError("当前运行不在讨论阶段");
      this.sqlite.prepare("UPDATE orchestration_run SET status='running',phase='planning',updated_at=? WHERE id=?").run(timestamp(), id);
      return this.getOrchestrationRun(id);
    }
    const next = action === "pause" ? "paused" : action === "resume" ? "running" : "cancelled";
    if (action === "pause" && !["planning", "queued", "running", "blocked"].includes(current.status)) throw new ConflictError("当前运行不能暂停");
    if (action === "resume" && !["paused", "blocked"].includes(current.status)) throw new ConflictError("当前运行不能恢复");
    if (action === "cancel" && ["completed", "cancelled"].includes(current.status)) throw new ConflictError("当前运行已经结束");
    this.sqlite.prepare("UPDATE orchestration_run SET status=?,updated_at=?,completed_at=CASE WHEN ?='cancelled' THEN ? ELSE completed_at END WHERE id=?").run(next, timestamp(), next, timestamp(), id);
    if (next === "cancelled") this.sqlite.prepare("UPDATE orchestration_node SET status='cancelled',updated_at=? WHERE run_id=? AND status NOT IN ('completed','cancelled')").run(timestamp(), id);
    return this.getOrchestrationRun(id);
  }

  updateOrchestrationRun(id: string, input: { status?: OrchestrationRunStatus; phase?: OrchestrationRun["phase"]; summary?: string | null; error?: string | null }): OrchestrationRun {
    const current = this.getOrchestrationRun(id);
    const nextStatus = input.status ?? current.status;
    const completedAt = ["completed", "failed", "cancelled"].includes(nextStatus) ? timestamp() : current.completedAt;
    this.sqlite.prepare("UPDATE orchestration_run SET status=?,phase=?,summary=?,error=?,updated_at=?,completed_at=? WHERE id=?").run(nextStatus, input.phase ?? current.phase, input.summary === undefined ? current.summary : input.summary, input.error === undefined ? current.error : input.error, timestamp(), completedAt, id);
    return this.getOrchestrationRun(id);
  }

  createOrchestrationNode(input: { runId: string; title: string; description?: string | null; type?: OrchestrationNodeType; priority?: number; agentId?: string | null; dependencies?: string[]; parallel?: boolean; issueId?: string | null }): OrchestrationNode {
    const run = this.getOrchestrationRun(input.runId);
    const id = crypto.randomUUID();
    const dependencies = [...new Set(input.dependencies ?? [])];
    for (const dependency of dependencies) {
      const exists = this.sqlite.prepare("SELECT 1 FROM orchestration_node WHERE id=? AND run_id=?").get(dependency, run.id);
      if (!exists) throw new ConflictError("编排节点依赖不存在");
      if (dependency === id) throw new ConflictError("编排节点不能依赖自身");
    }
    const nodeType = input.type ?? "task";
    if (nodeType === "task" && (!input.issueId || !input.agentId)) throw new ConflictError("任务编排节点必须同时关联 Issue 和负责人 Agent");
    if (input.agentId) this.assertAgentInWorkspace(input.agentId, run.workspaceId);
    if (input.issueId && this.getIssue(input.issueId).workspaceId !== run.workspaceId) throw new ConflictError("编排节点 Issue 不属于当前工作区");
    const now = timestamp();
    this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO orchestration_node (id,run_id,issue_id,title,description,type,status,priority,agent_id,parallel,created_at,updated_at) VALUES (?,?,?,?,?,?,?, ?,?,?,?,?)").run(id, run.id, input.issueId ?? null, input.title.trim(), input.description ?? null, nodeType, dependencies.length ? "planned" : "ready", input.priority ?? 0, input.agentId ?? null, input.parallel ? 1 : 0, now, now);
      const edge = this.sqlite.prepare("INSERT INTO orchestration_edge (run_id,from_node_id,to_node_id) VALUES (?,?,?)");
      for (const dependency of dependencies) edge.run(run.id, dependency, id);
    })();
    return this.getOrchestrationNode(id);
  }

  getOrchestrationNode(id: string): OrchestrationNode {
    const row = this.sqlite.prepare("SELECT * FROM orchestration_node WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("编排节点不存在");
    return this.mapOrchestrationNode(row);
  }

  getOrchestrationNodeByTask(taskId: string): OrchestrationNode | null {
    const row = this.sqlite.prepare("SELECT * FROM orchestration_node WHERE task_id=?").get(taskId) as Row | undefined;
    return row ? this.mapOrchestrationNode(row) : null;
  }

  listOrchestrationNodes(runId: string): OrchestrationNode[] {
    const rows = this.sqlite.prepare("SELECT * FROM orchestration_node WHERE run_id=? ORDER BY priority DESC, created_at, rowid").all(runId) as Row[];
    return rows.map((row) => this.mapOrchestrationNode(row));
  }

  updateOrchestrationNode(id: string, input: { status?: OrchestrationNodeStatus; taskId?: string | null; agentId?: string | null; reviewStatus?: "pending" | "passed" | "failed" | "skipped"; error?: string | null; result?: string | null }): OrchestrationNode {
    const current = this.getOrchestrationNode(id);
    const status = input.status ?? current.status;
    this.sqlite.prepare("UPDATE orchestration_node SET status=?,task_id=?,agent_id=?,review_status=?,error=?,result=?,updated_at=? WHERE id=?").run(status, input.taskId === undefined ? current.taskId : input.taskId, input.agentId === undefined ? current.agentId : input.agentId, input.reviewStatus ?? current.reviewStatus, input.error === undefined ? current.error : input.error, input.result === undefined ? current.result : input.result, timestamp(), id);
    return this.getOrchestrationNode(id);
  }

  retryOrchestrationNode(id: string, note?: string | null): OrchestrationNode {
    const current = this.getOrchestrationNode(id);
    if (!["failed", "review", "blocked"].includes(current.status)) throw new ConflictError("当前节点不能重试");
    this.sqlite.prepare("UPDATE orchestration_node SET status='ready',task_id=NULL,review_status='pending',error=?,retry_count=retry_count+1,updated_at=? WHERE id=?").run(note ?? null, timestamp(), id);
    return this.getOrchestrationNode(id);
  }

  dispatchReadyOrchestrationNodes(workspaceId: string): Task[] {
    const runs = this.listOrchestrationRuns(workspaceId).filter((run) => ["planning", "queued", "running"].includes(run.status));
    const created: Task[] = [];
    for (const run of runs) {
      const nodes = this.listOrchestrationNodes(run.id);
      const active = nodes.filter((node) => ["planned", "ready", "running", "review"].includes(node.status));
      for (const node of active.filter((item) => ["planned", "ready"].includes(item.status))) {
        const dependencies = node.dependencies.map((dependency) => nodes.find((item) => item.id === dependency)).filter(Boolean) as OrchestrationNode[];
        if (dependencies.some((dependency) => dependency.status !== "completed")) continue;
        if (!node.parallel && active.some((item) => item.id !== node.id && ["running", "review"].includes(item.status))) continue;
        if (!node.issueId || !node.agentId) continue;
        const taskId = this.insertTask(node.agentId, node.issueId, null, node.priority);
        this.updateOrchestrationNode(node.id, { status: "running", taskId });
        created.push(this.getTask(taskId));
      }
    }
    return created;
  }

  private mapOrchestrationRun(row: Row): OrchestrationRun {
    const counts = {} as Record<OrchestrationNodeStatus, number>;
    for (const status of ["discussing", "planned", "blocked", "ready", "running", "review", "completed", "failed", "cancelled"] as OrchestrationNodeStatus[]) counts[status] = Number((this.sqlite.prepare("SELECT COUNT(*) value FROM orchestration_node WHERE run_id=? AND status=?").get(row.id, status) as Row).value);
    return { id: row.id, workspaceId: row.workspace_id, primaryAgentId: row.primary_agent_id, sourceMessageId: row.source_message_id ?? null, status: row.status, phase: row.phase, summary: row.summary ?? null, error: row.error ?? null, createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at ?? null, nodeCounts: counts };
  }

  private mapOrchestrationNode(row: Row): OrchestrationNode {
    const dependencies = (this.sqlite.prepare("SELECT from_node_id FROM orchestration_edge WHERE run_id=? AND to_node_id=? ORDER BY from_node_id").all(row.run_id, row.id) as Row[]).map((item) => item.from_node_id);
    return { id: row.id, runId: row.run_id, issueId: row.issue_id ?? null, taskId: row.task_id ?? null, title: row.title, description: row.description ?? null, type: row.type, status: row.status, priority: Number(row.priority), agentId: row.agent_id ?? null, reviewStatus: row.review_status, retryCount: Number(row.retry_count), parallel: Boolean(row.parallel), dependencies, error: row.error ?? null, result: row.result ?? null, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  getMainAgentWorkspace(workspaceId: string, limit = 100): MainAgentWorkspace {
    this.getWorkspace(workspaceId);
    const agent = this.getPrimaryAgent(workspaceId);
    const rows = this.sqlite.prepare("SELECT * FROM main_agent_message WHERE workspace_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(workspaceId, Math.min(200, Math.max(1, limit))) as Row[];
    return { agent, participants: this.listAgents(workspaceId), messages: rows.reverse().map((row) => this.mapMainAgentMessage(row)) };
  }

  createMainAgentMessage(workspaceId: string, agentId: string, role: "user" | "assistant", content: string, status: "pending" | "completed" | "failed", sessionId: string | null = null): MainAgentMessage {
    this.getWorkspace(workspaceId);
    const agent = this.getAgent(agentId);
    if (!agent.isPrimary || agent.workspaceId !== workspaceId || agent.deletedAt) throw new ConflictError("请先配置可用的主 Agent");
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO main_agent_message (id,workspace_id,agent_id,role,content,status,session_id,created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, workspaceId, agentId, role, content, status, sessionId, timestamp());
    return this.getMainAgentMessage(id);
  }

  getMainAgentMessage(id: string): MainAgentMessage {
    const row = this.sqlite.prepare("SELECT * FROM main_agent_message WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("主 Agent 消息不存在");
    return this.mapMainAgentMessage(row);
  }

  completeMainAgentMessage(id: string, content: string, sessionId: string | null, error: string | null = null): MainAgentMessage {
    this.sqlite.prepare("UPDATE main_agent_message SET content=?, status=?, session_id=?, error=? WHERE id=?").run(content, error ? "failed" : "completed", sessionId, error, id);
    return this.getMainAgentMessage(id);
  }

  createAgentConversationMessage(workspaceId: string, agentId: string, issueId: string, content: string): AgentConversationTurn {
    this.getWorkspace(workspaceId);
    const agent = this.getAgent(agentId);
    const issue = this.getIssue(issueId);
    if (agent.workspaceId !== workspaceId || issue.workspaceId !== workspaceId) throw new ConflictError("Agent 和 Issue 必须属于当前工作区");
    if (agent.deletedAt || agent.status === "offline") throw new ConflictError("该 Agent 当前不可用");
    if (issue.deletedAt || ["done", "cancelled"].includes(issue.status)) throw new ConflictError("已结束或删除的 Issue 不能继续执行，请先重新打开");
    if (issue.assigneeId !== agentId) throw new ConflictError("只能向当前负责该 Issue 的 Agent 发送指令");
    if (!issue.projectId) throw new ConflictError("请先将 Issue 加入项目");
    const project = this.getProject(issue.projectId);
    if (project.deletedAt || !project.gitReady) throw new ConflictError("项目尚未完成 Git 设置");

    const tasks = this.listTasks({ issueId }).filter((task) => task.agentId === agentId);
    let task = tasks.find((item) => ["queued", "dispatched", "running"].includes(item.status)) ?? null;
    if (!task) {
      const latest = tasks[0];
      const taskId = latest ? this.insertTask(agentId, issueId, null, latest.priority) : this.insertTask(agentId, issueId, null, 0);
      task = this.getTask(taskId);
      this.logActivity(workspaceId, issueId, "system", "web", latest ? "task.followup_created" : "task.created", { taskId, agentId, source: "agent_conversation" });
    }

    const now = timestamp();
    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO main_agent_message (id,workspace_id,agent_id,role,content,status,issue_id,task_id,delivery_state,created_at) VALUES (?,?,?,?,?,'completed',?,?, 'queued',?)").run(userId, workspaceId, agentId, "user", content.trim(), issueId, task!.id, now);
      const existing = this.sqlite.prepare("SELECT id FROM main_agent_message WHERE task_id=? AND role='assistant' AND status='pending' LIMIT 1").get(task!.id) as Row | undefined;
      if (!existing) this.sqlite.prepare("INSERT INTO main_agent_message (id,workspace_id,agent_id,role,content,status,issue_id,task_id,delivery_state,created_at) VALUES (?,?,?,?,?,'pending',?,?, 'queued',?)").run(assistantId, workspaceId, agentId, "assistant", "", issueId, task!.id, now);
    });
    run();
    const assistantRow = this.sqlite.prepare("SELECT id FROM main_agent_message WHERE task_id=? AND role='assistant' AND status='pending' ORDER BY created_at,rowid LIMIT 1").get(task.id) as Row;
    return { user: this.getMainAgentMessage(userId), assistant: this.getMainAgentMessage(assistantRow.id), task, deliveryState: "queued" };
  }

  claimAgentInstructions(taskId: string): MainAgentMessage[] {
    const rows = this.sqlite.prepare("SELECT * FROM main_agent_message WHERE task_id=? AND role='user' AND delivery_state='queued' ORDER BY created_at,rowid").all(taskId) as Row[];
    if (!rows.length) return [];
    this.sqlite.prepare("UPDATE main_agent_message SET delivery_state='delivered' WHERE task_id=? AND role='user' AND delivery_state='queued'").run(taskId);
    this.sqlite.prepare("UPDATE main_agent_message SET delivery_state='delivered' WHERE task_id=? AND role='assistant' AND status='pending'").run(taskId);
    return rows.map((row) => this.mapMainAgentMessage({ ...row, delivery_state: "delivered" }));
  }

  completeAgentConversationForTask(taskId: string, content: string, sessionId: string | null, error: string | null = null): void {
    this.sqlite.prepare("UPDATE main_agent_message SET content=?, status=?, session_id=?, error=?, delivery_state='responded' WHERE task_id=? AND role='assistant' AND status='pending'").run(content, error ? "failed" : "completed", sessionId, error, taskId);
  }

  createMainAgentToolCall(messageId: string, name: MainAgentToolName, args: Record<string, unknown>): MainAgentToolCall {
    this.getMainAgentMessage(messageId);
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO main_agent_tool_call (id,message_id,name,arguments_json,status,created_at) VALUES (?,?,?,?, 'running',?)").run(id, messageId, name, JSON.stringify(args), timestamp());
    return this.getMainAgentToolCall(id);
  }

  completeMainAgentToolCall(id: string, result: unknown, failed = false): MainAgentToolCall {
    this.sqlite.prepare("UPDATE main_agent_tool_call SET result_json=?, status=?, completed_at=? WHERE id=?").run(JSON.stringify(result ?? null), failed ? "failed" : "completed", timestamp(), id);
    return this.getMainAgentToolCall(id);
  }

  latestMainAgentSession(workspaceId: string, agentId: string): string | null {
    const row = this.sqlite.prepare("SELECT session_id FROM main_agent_message WHERE workspace_id=? AND agent_id=? AND session_id IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1").get(workspaceId, agentId) as Row | undefined;
    return row?.session_id ?? null;
  }

  private getMainAgentToolCall(id: string): MainAgentToolCall {
    const row = this.sqlite.prepare("SELECT * FROM main_agent_tool_call WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("主 Agent 工具记录不存在");
    return mapMainAgentToolCall(row);
  }

  private mapMainAgentMessage(row: Row): MainAgentMessage {
    const tools = (this.sqlite.prepare("SELECT * FROM main_agent_tool_call WHERE message_id=? ORDER BY created_at,rowid").all(row.id) as Row[]).map(mapMainAgentToolCall);
    const agent = this.getAgent(row.agent_id);
    const issue = row.issue_id ? this.getIssue(row.issue_id) : null;
    return { id: row.id, workspaceId: row.workspace_id, agentId: row.agent_id, role: row.role, content: row.content, status: row.status, sessionId: row.session_id ?? null, error: row.error ?? null, issueId: row.issue_id ?? null, taskId: row.task_id ?? null, deliveryState: row.delivery_state ?? null, agent: { id: agent.id, name: agent.name, isPrimary: Boolean(agent.isPrimary) }, issue: issue ? { id: issue.id, title: issue.title } : null, createdAt: row.created_at, tools };
  }

  deleteAgent(id: string): Agent {
    const current = this.getAgent(id);
    if (current.deletedAt) throw new ConflictError("Agent 已删除");
    const active = Number((this.sqlite.prepare("SELECT COUNT(*) value FROM task WHERE agent_id=? AND status IN ('queued','dispatched','running')").get(id) as Row).value);
    if (active) throw new ConflictError("Agent 仍有排队或执行中的 Task，请先取消或等待结束");
    const assigned = this.sqlite.prepare("SELECT id FROM issue WHERE assignee_type='agent' AND assignee_id=?").all(id) as Row[];
    const now = timestamp();
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET assignee_type=NULL, assignee_id=NULL, updated_at=? WHERE assignee_type='agent' AND assignee_id=?").run(now, id);
      for (const issue of assigned) this.insertActivity(current.workspaceId, issue.id, "system", "web", "issue.unassigned", { agentId: id, reason: "agent.deleted" });
      this.sqlite.prepare("UPDATE agent SET status='offline', deleted_at=? WHERE id=?").run(now, id);
      this.sqlite.prepare("UPDATE chat_participant SET removed_at=? WHERE agent_id=? AND removed_at IS NULL").run(now, id);
      this.insertActivity(current.workspaceId, null, "system", "web", "agent.deleted", { agentId: id, unassignedIssueCount: assigned.length });
    });
    run();
    return this.getAgent(id);
  }

  restoreAgent(id: string): Agent {
    const current = this.getAgent(id);
    if (!current.deletedAt) throw new ConflictError("Agent 未被删除");
    const duplicate = this.sqlite.prepare("SELECT 1 FROM agent WHERE workspace_id=? AND deleted_at IS NULL AND lower(name)=lower(?) AND id!=?").get(current.workspaceId, current.name, id);
    if (duplicate) throw new ConflictError("当前工作区已有同名 Agent，请先重命名现有 Agent");
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE agent SET status='idle', deleted_at=NULL, is_primary=0 WHERE id=?").run(id);
      const lobby = this.ensureChatLobby(current.workspaceId);
      this.sqlite.prepare("INSERT INTO chat_participant (room_id,agent_id,joined_at,removed_at) VALUES (?,?,?,NULL) ON CONFLICT(room_id,agent_id) DO UPDATE SET removed_at=NULL").run(lobby.id, id, timestamp());
      this.insertActivity(current.workspaceId, null, "system", "web", "agent.restored", { agentId: id });
    });
    run();
    return this.getAgent(id);
  }

  permanentlyDeleteAgent(id: string): AgentPermanentDeleteResult {
    const current = this.getAgent(id);
    if (!current.deletedAt) throw new ConflictError("请先删除 Agent，再执行彻底删除");
    const workDirs = (this.sqlite.prepare("SELECT DISTINCT t.work_dir FROM task t WHERE t.agent_id=? AND t.work_dir IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project p WHERE p.source_path=t.work_dir)").all(id) as Row[]).map((row) => String(row.work_dir));
    const idPattern = `%${id}%`;
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE project SET lead_type=NULL, lead_id=NULL WHERE lead_type='agent' AND lead_id=?").run(id);
      this.sqlite.prepare("UPDATE issue SET assignee_type=NULL, assignee_id=NULL, updated_at=? WHERE assignee_type='agent' AND assignee_id=?").run(timestamp(), id);
      this.sqlite.prepare("UPDATE issue SET creator_type='system', creator_id='deleted-agent' WHERE creator_type='agent' AND creator_id=?").run(id);
      this.sqlite.prepare("UPDATE comment SET author_type='system', author_id='deleted-agent' WHERE author_type='agent' AND author_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task_git_commit WHERE task_id IN (SELECT id FROM task WHERE agent_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task_event WHERE task_id IN (SELECT id FROM task WHERE agent_id=?)").run(id);
      this.sqlite.prepare("UPDATE git_operation SET task_id=NULL WHERE task_id IN (SELECT id FROM task WHERE agent_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task WHERE agent_id=?").run(id);
      this.sqlite.prepare("DELETE FROM agent_greeting WHERE agent_id=?").run(id);
      this.sqlite.prepare("DELETE FROM main_agent_tool_call WHERE message_id IN (SELECT id FROM main_agent_message WHERE agent_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM main_agent_message WHERE agent_id=?").run(id);
      this.sqlite.prepare("DELETE FROM agent_quota WHERE agent_id=?").run(id);
      this.sqlite.prepare("DELETE FROM activity_log WHERE (actor_type='agent' AND actor_id=?) OR metadata LIKE ?").run(id, idPattern);
      this.sqlite.prepare("DELETE FROM agent WHERE id=?").run(id);
      this.insertActivity(current.workspaceId, null, "system", "web", "agent.permanently_deleted", { agentName: current.name });
    });
    run();
    return { id, permanentlyDeleted: true, removedWorkDirCount: this.removeSafeWorkDirs(workDirs) };
  }

  recordAgentGreeting(agentId: string, prompt: string, result: AgentTestResult): string {
    const agent = this.getAgent(agentId);
    if (agent.deletedAt) throw new ConflictError("已删除 Agent 不能测试");
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO agent_greeting (id, agent_id, prompt, response, error, ok, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, agentId, prompt, result.message, result.error, result.ok ? 1 : 0, result.durationMs, new Date().toISOString(),
    );
    return id;
  }

  listIssues(workspaceId: string, filters: { status?: string; projectId?: string; assigneeId?: string; search?: string; deleted?: boolean | string } = {}): Issue[] {
    const deleted = filters.deleted === true || filters.deleted === "true";
    const conditions = ["i.workspace_id = ?", `i.deleted_at IS ${deleted ? "NOT NULL" : "NULL"}`];
    const values: unknown[] = [workspaceId];
    if (filters.status) { conditions.push("i.status = ?"); values.push(filters.status); }
    if (filters.projectId) { conditions.push("i.project_id = ?"); values.push(filters.projectId); }
    if (filters.assigneeId) { conditions.push("i.assignee_id = ?"); values.push(filters.assigneeId); }
    if (filters.search) { conditions.push("(i.title LIKE ? OR i.description LIKE ?)"); values.push(`%${filters.search}%`, `%${filters.search}%`); }
    const sql = `SELECT i.*, a.name assignee_name, p.title project_title FROM issue i LEFT JOIN agent a ON i.assignee_type='agent' AND i.assignee_id=a.id LEFT JOIN project p ON p.id=i.project_id WHERE ${conditions.join(" AND ")} ORDER BY i.status, i.position, i.updated_at DESC`;
    return (this.sqlite.prepare(sql).all(...values) as Row[]).map(mapIssue);
  }

  getIssue(id: string): Issue {
    const row = this.sqlite.prepare(`SELECT i.*, a.name assignee_name, p.title project_title FROM issue i LEFT JOIN agent a ON i.assignee_type='agent' AND i.assignee_id=a.id LEFT JOIN project p ON p.id=i.project_id WHERE i.id=?`).get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Issue 不存在");
    return mapIssue(row);
  }

  getIssueDetail(id: string): IssueDetail {
    const issue = this.getIssue(id);
    return { issue, comments: this.listComments(id), tasks: this.listTasks({ issueId: id, includeDeleted: Boolean(issue.deletedAt) }), activity: this.listActivity(issue.workspaceId, id), reviews: this.listIssueReviews(id) };
  }

  createIssue(input: IssueCreateInput, git: { id?: string; branch?: string | null; worktreePath?: string | null; baseCommit?: string | null } = {}): Issue {
    this.getWorkspace(input.workspaceId);
    if (input.projectId && this.getProject(input.projectId).deletedAt) throw new ConflictError("已删除项目不能创建 Issue");
    if (input.parentIssueId) {
      const parent = this.getIssue(input.parentIssueId);
      if (parent.workspaceId !== input.workspaceId || parent.deletedAt) throw new ConflictError("父 Issue 不属于当前工作区或已删除");
    }
    if (input.assigneeId) this.assertAgentInWorkspace(input.assigneeId, input.workspaceId);
    const id = git.id ?? crypto.randomUUID();
    const now = timestamp();
    const acceptanceCriteria = validatedAcceptanceCriteria(input.acceptanceCriteria ?? []);
    const position = Number((this.sqlite.prepare("SELECT COALESCE(MAX(position), -1) + 1 value FROM issue WHERE workspace_id=? AND status=?").get(input.workspaceId, input.status ?? "backlog") as Row).value);
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare(`INSERT INTO issue (id, workspace_id, project_id, title, description, status, priority, assignee_type, assignee_id, creator_type, creator_id, parent_issue_id, position, due_date, acceptance_criteria, execution_mode, git_branch, git_worktree_path, git_base_commit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', 'web', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.workspaceId, input.projectId || null, input.title.trim(), input.description?.trim() || null, input.status ?? "backlog", input.priority ?? "medium", input.assigneeId ? "agent" : null, input.assigneeId || null, input.parentIssueId || null, position, input.dueDate || null, JSON.stringify(acceptanceCriteria), input.executionMode ?? "change", git.branch ?? null, git.worktreePath ?? null, git.baseCommit ?? null, now, now);
      if (input.assigneeId) this.insertTask(input.assigneeId, id, null, 0);
      this.insertActivity(input.workspaceId, id, "system", "web", "issue.created", { assigneeId: input.assigneeId ?? null });
    });
    run();
    if (input.projectId && input.assigneeId) this.ensureProjectChatParticipant(input.projectId, input.assigneeId);
    if (input.projectId) this.syncProjectProgress(input.projectId);
    return this.getIssue(id);
  }

  updateIssue(id: string, input: IssueUpdateInput): Issue {
    const current = this.getIssue(id);
    if (current.deletedAt) throw new ConflictError("已删除 Issue 不能编辑");
    if (input.projectId !== undefined && input.projectId !== current.projectId && (current.gitBranch || this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? LIMIT 1").get(id))) throw new ConflictError("已创建 Git 分支或 Task 的 Issue 不能移动到其他项目");
    if (input.executionMode !== undefined && input.executionMode !== current.executionMode && this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? LIMIT 1").get(id)) throw new ConflictError("已有 Task 的 Issue 不能修改执行模式");
    if (input.projectId && this.getProject(input.projectId).deletedAt) throw new ConflictError("不能移动到已删除项目");
    if (input.assigneeId) this.assertAgentInWorkspace(input.assigneeId, current.workspaceId);
    const assigneeChanged = input.assigneeId !== undefined && input.assigneeId !== current.assigneeId;
    const acceptanceCriteria = input.acceptanceCriteria === undefined ? current.acceptanceCriteria : validatedAcceptanceCriteria(input.acceptanceCriteria);
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare(`UPDATE issue SET title=?, description=?, project_id=?, status=?, priority=?, assignee_type=?, assignee_id=?, position=?, due_date=?, acceptance_criteria=?, execution_mode=?, updated_at=? WHERE id=?`).run(
        input.title?.trim() ?? current.title,
        input.description === undefined ? current.description : input.description,
        input.projectId === undefined ? current.projectId : input.projectId,
        input.status ?? current.status,
        input.priority ?? current.priority,
        input.assigneeId === undefined ? current.assigneeType : input.assigneeId ? "agent" : null,
        input.assigneeId === undefined ? current.assigneeId : input.assigneeId,
        input.position ?? current.position,
        input.dueDate === undefined ? current.dueDate : input.dueDate,
        JSON.stringify(acceptanceCriteria),
        input.executionMode ?? current.executionMode,
        timestamp(), id,
      );
      if (assigneeChanged && input.assigneeId && !this.hasActiveTask(id, input.assigneeId)) this.insertTask(input.assigneeId, id, null, 0);
      this.insertActivity(current.workspaceId, id, "system", "web", "issue.updated", input);
    });
    run();
    const updatedProjectId = input.projectId === undefined ? current.projectId : input.projectId;
    const updatedAssigneeId = input.assigneeId === undefined ? current.assigneeId : input.assigneeId;
    if (updatedProjectId && updatedAssigneeId) this.ensureProjectChatParticipant(updatedProjectId, updatedAssigneeId);
    if (current.projectId) this.syncProjectProgress(current.projectId);
    if (input.projectId && input.projectId !== current.projectId) this.syncProjectProgress(input.projectId);
    return this.getIssue(id);
  }

  setIssueGit(id: string, git: { branch: string; worktreePath: string | null; baseCommit: string }): Issue {
    const current = this.getIssue(id);
    if (current.deletedAt) throw new ConflictError("已删除 Issue 不能配置 Git");
    this.sqlite.prepare("UPDATE issue SET git_branch=?, git_worktree_path=?, git_base_commit=?, updated_at=? WHERE id=?").run(git.branch, git.worktreePath, git.baseCommit, timestamp(), id);
    return this.getIssue(id);
  }

  clearIssueGit(id: string): Issue {
    const current = this.getIssue(id);
    if (current.deletedAt) throw new ConflictError("已删除 Issue 不能配置 Git");
    this.sqlite.prepare("UPDATE issue SET git_branch=NULL, git_worktree_path=NULL, git_base_commit=NULL, git_merged_commit=NULL, git_merged_at=NULL, updated_at=? WHERE id=?").run(timestamp(), id);
    return this.getIssue(id);
  }

  setIssueWorktreePath(id: string, worktreePath: string | null): Issue {
    this.getIssue(id);
    this.sqlite.prepare("UPDATE issue SET git_worktree_path=?, updated_at=? WHERE id=?").run(worktreePath, timestamp(), id);
    return this.getIssue(id);
  }

  markIssueMerged(id: string, commit: string): Issue {
    this.sqlite.prepare("UPDATE issue SET git_merged_commit=?, git_merged_at=?, updated_at=? WHERE id=?").run(commit, timestamp(), timestamp(), id);
    return this.getIssue(id);
  }

  deleteIssue(id: string): Issue {
    const issue = this.getIssue(id);
    if (issue.deletedAt) throw new ConflictError("Issue 已删除");
    if (this.hasAnyActiveTask(id)) throw new ConflictError("Issue 仍有排队或执行中的 Task，请先取消或等待结束");
    const batch = crypto.randomUUID();
    const now = timestamp();
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET deleted_at=?, delete_batch_id=?, deleted_by_type='issue', updated_at=? WHERE id=?").run(now, batch, now, id);
      this.sqlite.prepare("UPDATE task SET deleted_at=?, delete_batch_id=?, deleted_by_type='issue' WHERE issue_id=? AND deleted_at IS NULL").run(now, batch, id);
      this.insertActivity(issue.workspaceId, id, "system", "web", "issue.deleted", { batch });
    });
    run();
    if (issue.projectId) this.syncProjectProgress(issue.projectId);
    return this.getIssue(id);
  }

  restoreIssue(id: string): Issue {
    const issue = this.getIssue(id);
    if (!issue.deletedAt) throw new ConflictError("Issue 未被删除");
    if (issue.deletedByType === "project") throw new ConflictError("请从已删除项目恢复该 Issue");
    if (issue.projectId && this.getProject(issue.projectId).deletedAt) throw new ConflictError("请先恢复所属项目");
    const batch = (this.sqlite.prepare("SELECT delete_batch_id FROM issue WHERE id=?").get(id) as Row).delete_batch_id;
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL, updated_at=? WHERE id=?").run(timestamp(), id);
      this.sqlite.prepare("UPDATE task SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL WHERE issue_id=? AND delete_batch_id=?").run(id, batch);
      this.insertActivity(issue.workspaceId, id, "system", "web", "issue.restored", { batch });
    });
    run();
    if (issue.projectId) this.syncProjectProgress(issue.projectId);
    return this.getIssue(id);
  }

  permanentlyDeleteIssueRecord(id: string): PermanentDeleteResult {
    const issue = this.getIssue(id);
    if (!issue.deletedAt) throw new ConflictError("请先删除 Issue，再执行彻底删除");
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET parent_issue_id=NULL WHERE parent_issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM issue_review WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task_git_commit WHERE task_id IN (SELECT id FROM task WHERE issue_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task_event WHERE task_id IN (SELECT id FROM task WHERE issue_id=?)").run(id);
      this.sqlite.prepare("UPDATE git_operation SET task_id=NULL WHERE task_id IN (SELECT id FROM task WHERE issue_id=?)").run(id);
      this.sqlite.prepare("DELETE FROM task WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM git_operation WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM comment WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM issue_subscriber WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM activity_log WHERE issue_id=?").run(id);
      this.sqlite.prepare("DELETE FROM issue WHERE id=?").run(id);
      this.insertActivity(issue.workspaceId, null, "system", "web", "issue.permanently_deleted", { issueTitle: issue.title });
    });
    run();
    if (issue.projectId) this.syncProjectProgress(issue.projectId);
    return { id, permanentlyDeleted: true, removedWorktreeCount: 0 };
  }

  listIssueReviews(issueId: string): IssueReview[] {
    this.getIssue(issueId);
    return (this.sqlite.prepare("SELECT * FROM issue_review WHERE issue_id=? ORDER BY created_at DESC, rowid DESC").all(issueId) as Row[]).map(mapIssueReview);
  }

  getIssueAcceptance(id: string): IssueAcceptanceDetail {
    const issue = this.getIssue(id);
    const completed = this.listTasks({ issueId: id }).find((task) => task.status === "completed") ?? null;
    return buildIssueAcceptance(id, issue.acceptanceCriteria, completed ? this.getTask(completed.id, true) : null);
  }

  prepareIssueAcceptance(id: string, results: AcceptanceCriterionResult[] | undefined, confirmedCriteria: string[] = [], legacyNote?: string): AcceptanceReviewSnapshot {
    const current = this.getIssue(id);
    if (current.deletedAt) throw new ConflictError("已删除 Issue 不能验收");
    if (current.status !== "in_review") throw new ConflictError("只有待验收 Issue 可以验收通过");
    if (this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? AND deleted_at IS NULL AND status IN ('queued','dispatched','running') LIMIT 1").get(id)) throw new ConflictError("Issue 仍有执行中的 Task，暂时不能验收");
    const detail = this.getIssueAcceptance(id);
    if (!detail.task) throw new ConflictError("Issue 没有已完成的 Task，不能正式验收");
    if (!results) {
      const confirmed = new Set(confirmedCriteria.map((criterion) => criterion.trim()).filter(Boolean));
      const missing = current.acceptanceCriteria.filter((criterion) => !confirmed.has(criterion.text));
      if (missing.length) throw new ConflictError(`还有 ${missing.length} 条验收标准未确认`);
      return {
        taskId: detail.task.id,
        results: current.acceptanceCriteria.map((criterion) => ({ criterion, passed: true, evidenceIds: [], note: legacyNote?.trim() || "旧版人工确认" })),
        evidence: [],
      };
    }
    const expected = new Map(current.acceptanceCriteria.map((criterion) => [criterion.text, criterion]));
    const available = new Map(detail.evidence.map((evidence) => [evidence.id, evidence]));
    const seen = new Set<string>();
    for (const result of results) {
      const criterion = expected.get(result.criterion.text);
      if (!criterion || criterion.type !== result.criterion.type || seen.has(criterion.text)) throw new ConflictError("验收结果与当前验收标准不一致");
      seen.add(criterion.text);
      if (!result.passed) throw new ConflictError(`验收标准未通过：${criterion.text}`);
      const selected = result.evidenceIds.map((evidenceId) => available.get(evidenceId));
      if (selected.some((evidence) => !evidence)) throw new ConflictError(`验收证据无效或不属于当前 Task：${criterion.text}`);
      if (selected.some((evidence) => evidence?.status === "failed")) throw new ConflictError(`所选证据包含失败结果：${criterion.text}`);
      if (criterion.type === "automated" && !selected.some((evidence) => evidence?.kind === "command" && evidence.status === "passed")) throw new ConflictError(`自动化测试缺少成功命令证据：${criterion.text}`);
      if (criterion.type === "browser" && !selected.some((evidence) => evidence?.kind === "browser" && evidence.status === "passed")) throw new ConflictError(`浏览器验收缺少真实浏览器证据：${criterion.text}`);
      if (criterion.type === "manual" && !result.note.trim()) throw new ConflictError(`人工检查需要填写验收说明：${criterion.text}`);
      if (criterion.type === "functional" && !selected.length && !result.note.trim()) throw new ConflictError(`功能验收需要选择证据或填写验证过程：${criterion.text}`);
    }
    if (seen.size !== expected.size) throw new ConflictError(`还有 ${expected.size - seen.size} 条验收标准未确认`);
    const evidenceIds = new Set(results.flatMap((result) => result.evidenceIds));
    return { taskId: detail.task.id, results, evidence: detail.evidence.filter((evidence) => evidenceIds.has(evidence.id)) };
  }

  acceptIssue(id: string, note?: string, confirmedCriteria: string[] = [], mergeCommit?: string | null, results?: AcceptanceCriterionResult[], prepared?: AcceptanceReviewSnapshot): IssueReviewResult {
    const current = this.getIssue(id);
    const snapshot = prepared ?? this.prepareIssueAcceptance(id, results, confirmedCriteria, note);
    const commentId = crypto.randomUUID();
    const reviewId = crypto.randomUUID();
    const content = note?.trim() ? `验收通过：${note.trim()}` : "验收通过，Issue 已正式交付。";
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET status='done', git_merged_commit=COALESCE(?, git_merged_commit), git_merged_at=CASE WHEN ? IS NULL THEN git_merged_at ELSE ? END, updated_at=? WHERE id=?").run(mergeCommit ?? null, mergeCommit ?? null, timestamp(), timestamp(), id);
      this.sqlite.prepare("INSERT INTO comment (id, issue_id, author_type, author_id, content, type, created_at) VALUES (?, ?, 'system', 'web', ?, 'status_change', ?)").run(commentId, id, content, timestamp());
      this.sqlite.prepare("INSERT INTO issue_review (id, issue_id, task_id, retry_task_id, decision, criteria, evidence_json, note, actor_type, actor_id, created_at) VALUES (?, ?, ?, NULL, 'accepted', ?, ?, ?, 'system', 'web', ?)").run(reviewId, id, snapshot.taskId, JSON.stringify(current.acceptanceCriteria.map((criterion) => criterion.text)), JSON.stringify(snapshot), note?.trim() || null, timestamp());
      this.insertActivity(current.workspaceId, id, "system", "web", "issue.accepted", { commentId, reviewId, taskId: snapshot.taskId, criteriaCount: current.acceptanceCriteria.length, from: current.status, to: "done" });
    });
    run();
    if (current.projectId) this.syncProjectProgress(current.projectId);
    return { issue: this.getIssue(id), comment: this.listComments(id).find((item) => item.id === commentId)!, task: null, review: this.listIssueReviews(id).find((item) => item.id === reviewId)! };
  }

  rejectIssue(id: string, feedback: string, failedCriteria: Array<{ criterion: { text: string; type: "functional" | "automated" | "browser" | "manual" }; note: string }> = []): IssueReviewResult {
    const current = this.getIssue(id);
    if (current.deletedAt) throw new ConflictError("已删除 Issue 不能驳回");
    if (current.status !== "in_review") throw new ConflictError("只有待验收 Issue 可以驳回");
    if (!current.assigneeId) throw new ConflictError("Issue 没有可重新执行的 Agent，请先分配负责人");
    this.assertAgentInWorkspace(current.assigneeId, current.workspaceId);
    if (this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? AND deleted_at IS NULL AND status IN ('queued','dispatched','running') LIMIT 1").get(id)) throw new ConflictError("Issue 已有执行中的 Task");
    const content = feedback.trim();
    if (!content) throw new ConflictError("请填写驳回原因和修改要求");
    const commentId = crypto.randomUUID();
    const reviewId = crypto.randomUUID();
    const reviewedTask = this.listTasks({ issueId: id }).find((task) => task.status === "completed") ?? null;
    let taskId = "";
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue SET status='todo', updated_at=? WHERE id=?").run(timestamp(), id);
      this.sqlite.prepare("INSERT INTO comment (id, issue_id, author_type, author_id, content, type, created_at) VALUES (?, ?, 'system', 'web', ?, 'status_change', ?)").run(commentId, id, `验收驳回：${content}`, timestamp());
      taskId = this.insertTask(current.assigneeId!, id, commentId, 1);
      const rejectionSnapshot = failedCriteria.length && reviewedTask ? { taskId: reviewedTask.id, results: failedCriteria.map((item) => ({ criterion: item.criterion, passed: false, evidenceIds: [], note: item.note })), evidence: [] } : null;
      this.sqlite.prepare("INSERT INTO issue_review (id, issue_id, task_id, retry_task_id, decision, criteria, evidence_json, note, actor_type, actor_id, created_at) VALUES (?, ?, ?, ?, 'rejected', ?, ?, ?, 'system', 'web', ?)").run(reviewId, id, reviewedTask?.id ?? null, taskId, JSON.stringify(failedCriteria.map((item) => item.criterion.text)), rejectionSnapshot ? JSON.stringify(rejectionSnapshot) : null, content, timestamp());
      this.insertActivity(current.workspaceId, id, "system", "web", "issue.rejected", { commentId, reviewId, reviewedTaskId: reviewedTask?.id ?? null, taskId, from: current.status, to: "in_progress" });
    });
    run();
    if (current.projectId) this.syncProjectProgress(current.projectId);
    return { issue: this.getIssue(id), comment: this.listComments(id).find((item) => item.id === commentId)!, task: this.getTask(taskId), review: this.listIssueReviews(id).find((item) => item.id === reviewId)! };
  }

  reorderIssues(workspaceId: string, updates: { id: string; status: IssueStatus; position: number }[]): Issue[] {
    const statement = this.sqlite.prepare("UPDATE issue SET status=?, position=?, updated_at=? WHERE id=? AND workspace_id=?");
    const run = this.sqlite.transaction(() => { for (const update of updates) { const result = statement.run(update.status, update.position, timestamp(), update.id, workspaceId); if (!result.changes) throw new NotFoundError(`Issue ${update.id} 不存在`); } });
    run();
    return this.listIssues(workspaceId);
  }

  listComments(issueId: string): Comment[] {
    const rows = this.sqlite.prepare(`SELECT c.*, CASE c.author_type WHEN 'agent' THEN a.name WHEN 'member' THEN m.name ELSE 'AgentForge' END author_name FROM comment c LEFT JOIN agent a ON c.author_type='agent' AND c.author_id=a.id LEFT JOIN member m ON c.author_type='member' AND c.author_id=m.id WHERE c.issue_id=? ORDER BY c.created_at`).all(issueId) as Row[];
    return rows.map(mapComment);
  }

  createComment(issueId: string, content: string, authorType: "member" | "system" = "system", authorId = "web"): { comment: Comment; triggeredTasks: Task[] } {
    const issue = this.getIssue(issueId);
    if (issue.deletedAt) throw new ConflictError("已删除 Issue 不能评论");
    const commentId = crypto.randomUUID();
    const mentions = extractMentions(content);
    if (mentions.length) {
      if (!issue.projectId) throw new ConflictError("无项目 Issue 不能通过 @mention 创建 Task");
      const project = this.getProject(issue.projectId);
      if (!project.gitReady || project.deletedAt || (issue.executionMode === "change" && !issue.gitBranch)) throw new ConflictError("项目或 Issue 尚未完成 Git 设置");
    }
    const taskIds: string[] = [];
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("INSERT INTO comment (id, issue_id, author_type, author_id, content, type, created_at) VALUES (?, ?, ?, ?, ?, 'comment', ?)").run(commentId, issueId, authorType, authorId, content.trim(), timestamp());
      for (const name of mentions) {
        const agent = this.sqlite.prepare("SELECT id FROM agent WHERE workspace_id=? AND deleted_at IS NULL AND lower(name)=?").get(issue.workspaceId, name) as Row | undefined;
        if (!agent || this.hasActiveTask(issueId, agent.id)) continue;
        taskIds.push(this.insertTask(agent.id, issueId, commentId, 0));
      }
      this.insertActivity(issue.workspaceId, issueId, authorType, authorId, "comment.created", { commentId, mentions, taskIds });
    });
    run();
    return { comment: this.listComments(issueId).find((comment) => comment.id === commentId)!, triggeredTasks: taskIds.map((id) => this.getTask(id)) };
  }

  listTasks(filters: { workspaceId?: string; issueId?: string; agentId?: string; status?: string; deleted?: boolean | string; includeDeleted?: boolean } = {}): Task[] {
    const where: string[] = [];
    const values: unknown[] = [];
    if (!filters.includeDeleted) where.push(`t.deleted_at IS ${filters.deleted === true || filters.deleted === "true" ? "NOT NULL" : "NULL"}`);
    if (filters.workspaceId) { where.push("i.workspace_id=?"); values.push(filters.workspaceId); }
    if (filters.issueId) { where.push("t.issue_id=?"); values.push(filters.issueId); }
    if (filters.agentId) { where.push("t.agent_id=?"); values.push(filters.agentId); }
    if (filters.status) { where.push("t.status=?"); values.push(filters.status); }
    const sql = `SELECT t.*, a.name agent_name, a.deleted_at agent_deleted_at, i.title issue_title FROM task t JOIN agent a ON a.id=t.agent_id JOIN issue i ON i.id=t.issue_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY t.created_at DESC, t.rowid DESC`;
    return (this.sqlite.prepare(sql).all(...values) as Row[]).map(mapTask);
  }

  listExecutionRuns(workspaceId: string, scope: "active" | "attention"): ExecutionRunSummary[] {
    const tasks = this.listTasks({ workspaceId });
    const latestByIssue = new Map<string, Task>();
    for (const task of tasks) if (!latestByIssue.has(task.issueId)) latestByIssue.set(task.issueId, task);
    const candidates = scope === "active"
      ? tasks.filter((task) => ["queued", "dispatched", "running"].includes(task.status))
      : [...latestByIssue.values()].filter((task) => task.status === "failed");
    return candidates.flatMap((task) => {
      const issue = this.getIssue(task.issueId);
      if (issue.deletedAt) return [];
      const project = issue.projectId ? this.getProject(issue.projectId) : null;
      if (project?.deletedAt) return [];
      const agent = this.getAgent(task.agentId);
      return [{
        taskId: task.id,
        status: task.status,
        priority: task.priority,
        sessionId: task.sessionId,
        workDir: task.workDir,
        branch: issue.executionMode === "read_only" ? project?.baseBranch ?? null : issue.gitBranch,
        createdAt: task.createdAt,
        dispatchedAt: task.dispatchedAt,
        startedAt: task.startedAt,
        completedAt: task.completedAt,
        error: task.error,
        deletedAt: task.deletedAt,
        deletedByType: task.deletedByType,
        issue: { id: issue.id, title: issue.title },
        project: project ? { id: project.id, title: project.title } : null,
        agent: { id: agent.id, name: agent.name, provider: agent.provider, model: agent.model },
      }];
    });
  }

  getExecutionRun(taskId: string): ExecutionRunDetail {
    const task = this.getTask(taskId);
    const summary = this.executionRunSummary(task);
    const events = this.listTaskEvents(taskId);
    const transcript = buildAgentTranscript([task], events);
    const lastMessage = transcript.filter((item) => item.type === "message" && item.role === "agent").at(-1);
    const delivery = transcript.filter((item) => item.type === "delivery").at(-1);
    const resultSummary = lastMessage?.type === "message" ? lastMessage.text : taskResultText(task.result);
    return {
      ...summary,
      resultSummary,
      tools: transcript.filter((item) => item.type === "tool").map((item) => ({
        id: item.id,
        name: item.name,
        summary: item.summary,
        status: item.status,
        input: item.input,
        output: item.output,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
      delivery: delivery?.type === "delivery" ? delivery.evidence : null,
      gitCommits: this.listTaskGitCommits(taskId),
      eventCount: events.length,
    };
  }

  listExecutionRunEvents(taskId: string, limit = 50, offset = 0, eventType?: string): ExecutionRunEventsPage {
    this.getTask(taskId);
    const all = this.listTaskEvents(taskId);
    const filtered = eventType ? all.filter((event) => event.eventType === eventType) : all;
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
      hasMore: offset + limit < filtered.length,
      eventTypes: [...new Set(all.map((event) => event.eventType))].sort(),
    };
  }

  private executionRunSummary(task: Task): ExecutionRunSummary {
    const issue = this.getIssue(task.issueId);
    const project = issue.projectId ? this.getProject(issue.projectId) : null;
    const agent = this.getAgent(task.agentId);
    return {
      taskId: task.id,
      status: task.status,
      priority: task.priority,
      sessionId: task.sessionId,
      workDir: task.workDir,
      branch: issue.executionMode === "read_only" ? project?.baseBranch ?? null : issue.gitBranch,
      createdAt: task.createdAt,
      dispatchedAt: task.dispatchedAt,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      error: task.error,
      deletedAt: task.deletedAt,
      deletedByType: task.deletedByType,
      issue: { id: issue.id, title: issue.title },
      project: project ? { id: project.id, title: project.title } : null,
      agent: { id: agent.id, name: agent.name, provider: agent.provider, model: agent.model },
    };
  }

  getTask(id: string, withEvents = false): Task {
    const row = this.sqlite.prepare("SELECT t.*, a.name agent_name, a.deleted_at agent_deleted_at, i.title issue_title FROM task t JOIN agent a ON a.id=t.agent_id JOIN issue i ON i.id=t.issue_id WHERE t.id=?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Task 不存在");
    const task = mapTask(row);
    if (withEvents) { task.events = this.listTaskEvents(id); task.gitCommits = this.listTaskGitCommits(id); }
    return task;
  }

  cancelTaskRecord(id: string): Task {
    const task = this.getTask(id);
    if (task.deletedAt) throw new ConflictError("已删除 Task 不能取消");
    if (["completed", "failed", "cancelled"].includes(task.status)) throw new ConflictError("终态 Task 不能取消");
    this.updateTaskStatus(id, "cancelled");
    const issue = this.getIssue(task.issueId);
    this.logActivity(issue.workspaceId, issue.id, "system", "web", "task.cancelled", { taskId: id });
    return this.getTask(id);
  }

  retryTask(id: string, priority?: number): Task {
    const task = this.getTask(id);
    if (task.deletedAt) throw new ConflictError("已删除 Task 不能重试");
    if (this.getAgent(task.agentId).deletedAt) throw new ConflictError("已删除 Agent 的 Task 不能重试");
    const issue = this.getIssue(task.issueId);
    if (issue.deletedAt) throw new ConflictError("已删除 Issue 的 Task 不能重试");
    if (!issue.projectId) throw new ConflictError("请先将 Issue 加入 Git 项目，再重试 Task");
    const project = this.getProject(issue.projectId);
    if (project.deletedAt) throw new ConflictError("已删除项目的 Task 不能重试");
    if (!project.gitReady || (issue.executionMode === "change" && !issue.gitBranch)) throw new ConflictError("项目或 Issue 尚未完成 Git 设置");
    if (!['failed', 'cancelled', 'completed'].includes(task.status)) throw new ConflictError("只有终态 Task 可以重试");
    const newId = this.insertTask(task.agentId, task.issueId, null, priority ?? task.priority);
    this.logActivity(issue.workspaceId, issue.id, "system", "web", "task.retried", { fromTaskId: id, taskId: newId });
    return this.getTask(newId);
  }

  deleteTask(id: string): Task {
    const task = this.getTask(id);
    if (task.deletedAt) throw new ConflictError("Task 已删除");
    if (["queued", "dispatched", "running"].includes(task.status)) throw new ConflictError("排队或执行中的 Task 不能删除，请先取消或等待结束");
    const batch = crypto.randomUUID();
    this.sqlite.prepare("UPDATE task SET deleted_at=?, delete_batch_id=?, deleted_by_type='task' WHERE id=?").run(timestamp(), batch, id);
    const issue = this.getIssue(task.issueId);
    this.logActivity(issue.workspaceId, issue.id, "system", "web", "task.deleted", { taskId: id, batch });
    return this.getTask(id);
  }

  restoreTask(id: string): Task {
    const task = this.getTask(id);
    if (!task.deletedAt) throw new ConflictError("Task 未被删除");
    if (task.deletedByType !== "task") throw new ConflictError(`请从已删除${task.deletedByType === "project" ? "项目" : " Issue"}恢复该 Task`);
    const issue = this.getIssue(task.issueId);
    if (issue.deletedAt) throw new ConflictError("请先恢复所属 Issue");
    if (issue.projectId && this.getProject(issue.projectId).deletedAt) throw new ConflictError("请先恢复所属项目");
    this.sqlite.prepare("UPDATE task SET deleted_at=NULL, delete_batch_id=NULL, deleted_by_type=NULL WHERE id=?").run(id);
    this.logActivity(issue.workspaceId, issue.id, "system", "web", "task.restored", { taskId: id });
    return this.getTask(id);
  }

  permanentlyDeleteTask(id: string): PermanentDeleteResult {
    const task = this.getTask(id);
    if (!task.deletedAt) throw new ConflictError("请先删除 Task，再执行彻底删除");
    const issue = this.getIssue(task.issueId);
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE issue_review SET task_id=NULL WHERE task_id=?").run(id);
      this.sqlite.prepare("UPDATE issue_review SET retry_task_id=NULL WHERE retry_task_id=?").run(id);
      this.sqlite.prepare("UPDATE git_operation SET task_id=NULL WHERE task_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task_git_commit WHERE task_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task_event WHERE task_id=?").run(id);
      this.sqlite.prepare("DELETE FROM task WHERE id=?").run(id);
      this.insertActivity(issue.workspaceId, issue.id, "system", "web", "task.permanently_deleted", { taskId: id });
    });
    run();
    return { id, permanentlyDeleted: true, removedWorktreeCount: 0 };
  }

  listTaskEvents(taskId: string): TaskEvent[] {
    return (this.sqlite.prepare("SELECT * FROM task_event WHERE task_id=? ORDER BY created_at, rowid").all(taskId) as Row[]).map(mapTaskEvent);
  }

  listTaskGitCommits(taskId: string): TaskGitCommit[] {
    return (this.sqlite.prepare("SELECT * FROM task_git_commit WHERE task_id=? ORDER BY ordinal").all(taskId) as Row[]).map(mapTaskGitCommit);
  }

  saveTaskGitResult(taskId: string, headBefore: string | null, headAfter: string | null, commits: Array<{ sha: string; subject: string; authorName: string | null; authoredAt: string | null; systemGenerated?: boolean }>): void {
    const insert = this.sqlite.prepare("INSERT OR IGNORE INTO task_git_commit (id, task_id, commit_sha, ordinal, subject, author_name, authored_at, system_generated, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const run = this.sqlite.transaction(() => {
      this.sqlite.prepare("UPDATE task SET git_head_before=?, git_head_after=? WHERE id=?").run(headBefore, headAfter, taskId);
      for (const [ordinal, commit] of commits.entries()) insert.run(crypto.randomUUID(), taskId, commit.sha, ordinal, commit.subject, commit.authorName, commit.authoredAt, commit.systemGenerated ? 1 : 0, timestamp());
    });
    run();
  }

  startGitOperation(input: { projectId: string; issueId?: string | null; taskId?: string | null; kind: string; cwd: string; command: string[]; headBefore?: string | null }): string {
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO git_operation (id, project_id, issue_id, task_id, kind, status, cwd, command_json, head_before, created_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)").run(id, input.projectId, input.issueId ?? null, input.taskId ?? null, input.kind, input.cwd, JSON.stringify(input.command), input.headBefore ?? null, timestamp());
    return id;
  }

  finishGitOperation(id: string, input: { ok: boolean; stdout?: string; stderr?: string; headAfter?: string | null }): void {
    this.sqlite.prepare("UPDATE git_operation SET status=?, stdout=?, stderr=?, head_after=?, completed_at=? WHERE id=?").run(input.ok ? "succeeded" : "failed", input.stdout?.slice(-16000) || null, input.stderr?.slice(-16000) || null, input.headAfter ?? null, timestamp(), id);
  }

  listGitOperations(projectId: string, limit = 30, offset = 0): { items: GitOperation[]; total: number } {
    const total = Number((this.sqlite.prepare("SELECT COUNT(*) value FROM git_operation WHERE project_id=?").get(projectId) as Row).value);
    const items = (this.sqlite.prepare("SELECT * FROM git_operation WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?").all(projectId, limit, offset) as Row[]).map(mapGitOperation);
    return { items, total };
  }

  interruptRunningGitOperations(): number {
    return this.sqlite.prepare("UPDATE git_operation SET status='interrupted', stderr=COALESCE(stderr, 'service restarted during Git operation'), completed_at=? WHERE status='running'").run(timestamp()).changes;
  }

  insertTaskEvents(taskId: string, events: { type: string; payload: unknown }[]): void {
    const statement = this.sqlite.prepare("INSERT INTO task_event (id, task_id, event_type, payload, created_at) VALUES (?, ?, ?, ?, ?)");
    const run = this.sqlite.transaction(() => { for (const event of events) statement.run(crypto.randomUUID(), taskId, event.type, JSON.stringify(event.payload), timestamp()); });
    run();
  }

  listAgentSessions(agentId: string, limit = 20, offset = 0): AgentSessionsPage {
    this.getAgent(agentId);
    const tasks = this.listTasks({ agentId, includeDeleted: true }).reverse();
    const groups = new Map<string, { sessionId: string | null; tasks: Task[]; events: TaskEvent[] }>();
    const sessionOrder = new Map<string, number>();
    for (const [taskIndex, task] of tasks.entries()) {
      const sessionKey = task.sessionId ?? `task:${task.id}`;
      const group = groups.get(sessionKey) ?? { sessionId: task.sessionId, tasks: [], events: [] };
      group.tasks.push(task);
      group.events.push(...this.listTaskEvents(task.id));
      groups.set(sessionKey, group);
      sessionOrder.set(sessionKey, taskIndex);
    }
    const items: AgentSessionSummary[] = [...groups.entries()].map(([sessionKey, group]) => {
      const latestTask = group.tasks.at(-1)!;
      const updatedAt = group.tasks.reduce((latest, task) => maxTimestamp(latest, task.completedAt ?? task.startedAt ?? task.createdAt), group.tasks[0]!.createdAt);
      let totalTokens = 0;
      for (const task of group.tasks) {
        const usage = group.events.filter((event) => event.taskId === task.id && event.eventType === "usage_update").map((event) => Number(objectPayload(event.payload).total_tokens ?? 0));
        totalTokens += usage.length ? Math.max(...usage) : 0;
      }
      return {
        kind: "task" as const,
        sessionKey,
        sessionId: group.sessionId,
        issueId: latestTask.issueId,
        issueTitle: latestTask.issueTitle ?? latestTask.issueId,
        status: latestTask.status,
        taskCount: group.tasks.length,
        eventCount: group.events.length,
        toolCallCount: group.events.filter((event) => event.eventType === "tool_call").length,
        totalTokens,
        startedAt: group.tasks[0]!.startedAt ?? group.tasks[0]!.createdAt,
        updatedAt,
      };
    });
    const greetings = this.listAgentGreetings(agentId);
    for (const greeting of greetings) {
      items.push({
        kind: "greeting",
        sessionKey: `greeting:${greeting.id}`,
        sessionId: null,
        issueId: greeting.id,
        issueTitle: "打招呼测试",
        status: greeting.ok ? "completed" : "failed",
        taskCount: 0,
        eventCount: greetingEventCount(greeting),
        toolCallCount: 0,
        totalTokens: 0,
        startedAt: greeting.created_at,
        updatedAt: greeting.created_at,
      });
    }
    items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)
      || (right.kind === "greeting" ? 1 : 0) - (left.kind === "greeting" ? 1 : 0)
      || ((sessionOrder.get(right.sessionKey) ?? 0) - (sessionOrder.get(left.sessionKey) ?? 0)));
    const totalTasks = tasks.length;
    const successfulTasks = tasks.filter((task) => task.status === "completed").length;
    const successfulGreetings = greetings.filter((greeting) => Boolean(greeting.ok)).length;
    const totalAttempts = totalTasks + greetings.length;
    const stats: AgentHistoryStats = {
      totalSessions: items.length,
      totalTasks,
      successfulTasks,
      greetingCount: greetings.length,
      successfulGreetings,
      successRate: totalAttempts ? Math.round((successfulTasks + successfulGreetings) / totalAttempts * 1000) / 10 : 0,
      toolCallCount: items.reduce((sum, item) => sum + item.toolCallCount, 0),
    };
    const safeLimit = Math.min(100, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    return { items: items.slice(safeOffset, safeOffset + safeLimit), total: items.length, limit: safeLimit, offset: safeOffset, hasMore: safeOffset + safeLimit < items.length, stats };
  }

  getAgentSession(agentId: string, sessionKey: string): AgentSessionDetail {
    const source = this.agentSessionSource(agentId, sessionKey);
    return {
      kind: source.kind,
      sessionKey,
      sessionId: source.sessionId,
      tasks: source.tasks,
      transcript: buildAgentTranscript(source.tasks, source.events),
      eventCount: source.events.length,
      rawEventCount: source.events.filter((event) => event.eventType === "raw_provider_event").length,
    };
  }

  listAgentSessionEvents(agentId: string, sessionKey: string, limit = 50, offset = 0, eventType?: string): AgentSessionEventsPage {
    const source = this.agentSessionSource(agentId, sessionKey);
    const eventTypes = [...new Set(source.events.map((event) => event.eventType))].sort();
    const filtered = eventType ? source.events.filter((event) => event.eventType === eventType) : source.events;
    const safeLimit = Math.min(200, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    return { items: filtered.slice(safeOffset, safeOffset + safeLimit), eventTypes, total: filtered.length, limit: safeLimit, offset: safeOffset, hasMore: safeOffset + safeLimit < filtered.length };
  }

  private agentSessionSource(agentId: string, sessionKey: string): { kind: "task" | "greeting"; sessionId: string | null; tasks: Task[]; events: TaskEvent[] } {
    this.getAgent(agentId);
    if (sessionKey.startsWith("greeting:")) {
      const greeting = this.sqlite.prepare("SELECT * FROM agent_greeting WHERE id=? AND agent_id=?").get(sessionKey.slice("greeting:".length), agentId) as AgentGreetingRow | undefined;
      if (!greeting) throw new NotFoundError("会话不存在");
      return { kind: "greeting", sessionId: null, tasks: [], events: greetingEvents(greeting) };
    }
    const tasks = this.listTasks({ agentId, includeDeleted: true }).filter((task) => (task.sessionId ?? `task:${task.id}`) === sessionKey).reverse();
    if (!tasks.length) throw new NotFoundError("会话不存在");
    const taskOrder = new Map(tasks.map((task, index) => [task.id, index]));
    const events = tasks.flatMap((task) => this.listTaskEvents(task.id).map((event, index) => ({ event, index })))
      .sort((left, right) => left.event.createdAt.localeCompare(right.event.createdAt) || (taskOrder.get(left.event.taskId)! - taskOrder.get(right.event.taskId)!) || left.index - right.index)
      .map(({ event }) => event);
    return { kind: "task", sessionId: tasks[0]!.sessionId, tasks, events };
  }

  listActivity(workspaceId: string, issueId?: string): Activity[] {
    const sql = `SELECT l.*, i.title issue_title, CASE l.actor_type WHEN 'agent' THEN a.name WHEN 'member' THEN m.name ELSE 'AgentForge' END actor_name FROM activity_log l LEFT JOIN issue i ON i.id=l.issue_id LEFT JOIN agent a ON l.actor_type='agent' AND l.actor_id=a.id LEFT JOIN member m ON l.actor_type='member' AND l.actor_id=m.id WHERE l.workspace_id=? ${issueId ? "AND l.issue_id=?" : ""} ORDER BY l.created_at DESC LIMIT 50`;
    return (this.sqlite.prepare(sql).all(...(issueId ? [workspaceId, issueId] : [workspaceId])) as Row[]).map(mapActivity);
  }

  overview(workspaceId: string): Overview {
    const count = (sql: string, ...args: unknown[]) => Number((this.sqlite.prepare(sql).get(...args) as Row).value);
    const statusRows = this.sqlite.prepare("SELECT status, COUNT(*) value FROM issue WHERE workspace_id=? AND deleted_at IS NULL GROUP BY status").all(workspaceId) as Row[];
    const issueStatusCounts = Object.fromEntries(["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled"].map((status) => [status, 0])) as Overview["issueStatusCounts"];
    for (const row of statusRows) issueStatusCounts[row.status as IssueStatus] = Number(row.value);
    return {
      counts: {
        openIssues: count("SELECT COUNT(*) value FROM issue WHERE workspace_id=? AND deleted_at IS NULL AND status NOT IN ('done','cancelled')", workspaceId),
        runningTasks: count("SELECT COUNT(*) value FROM task t JOIN issue i ON i.id=t.issue_id JOIN project p ON p.id=i.project_id WHERE i.workspace_id=? AND t.deleted_at IS NULL AND i.deleted_at IS NULL AND p.deleted_at IS NULL AND t.status IN ('queued','dispatched','running')", workspaceId),
        activeAgents: count("SELECT COUNT(*) value FROM agent WHERE workspace_id=? AND deleted_at IS NULL AND status!='offline'", workspaceId),
        projects: count("SELECT COUNT(*) value FROM project WHERE workspace_id=? AND deleted_at IS NULL", workspaceId),
      }, issueStatusCounts, recentActivity: this.listActivity(workspaceId).slice(0, 8), recentTasks: this.listTasks({ workspaceId }).slice(0, 6),
    };
  }

  queuedTasks(): Task[] { return this.listTasks({ status: "queued" }).reverse(); }
  activeTaskCount(agentId: string): number { return Number((this.sqlite.prepare("SELECT COUNT(*) value FROM task WHERE agent_id=? AND deleted_at IS NULL AND status IN ('dispatched','running')").get(agentId) as Row).value); }
  hasActiveTask(issueId: string, agentId: string): boolean { return Boolean(this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? AND agent_id=? AND deleted_at IS NULL AND status IN ('queued','dispatched','running') LIMIT 1").get(issueId, agentId)); }
  hasAnyActiveTask(issueId: string): boolean { return Boolean(this.sqlite.prepare("SELECT 1 FROM task WHERE issue_id=? AND deleted_at IS NULL AND status IN ('queued','dispatched','running') LIMIT 1").get(issueId)); }
  hasActiveProjectTask(projectId: string): boolean { return Boolean(this.sqlite.prepare("SELECT 1 FROM task t JOIN issue i ON i.id=t.issue_id WHERE i.project_id=? AND t.deleted_at IS NULL AND i.deleted_at IS NULL AND t.status IN ('queued','dispatched','running') LIMIT 1").get(projectId)); }
  listProjectActiveWork(projectId: string): ProjectActiveWork[] {
    this.getProject(projectId);
    const rows = this.sqlite.prepare(`SELECT
      t.id task_id, t.status task_status, t.created_at task_created_at, t.dispatched_at, t.started_at, t.work_dir,
      a.id agent_id, a.name agent_name, a.provider agent_provider, a.model agent_model, a.status agent_status,
      i.id issue_id, i.title issue_title, i.execution_mode, i.git_branch,
      p.source_path, p.base_branch
      FROM task t
      JOIN issue i ON i.id=t.issue_id
      JOIN project p ON p.id=i.project_id
      JOIN agent a ON a.id=t.agent_id
      WHERE p.id=? AND p.deleted_at IS NULL AND i.deleted_at IS NULL AND t.deleted_at IS NULL AND a.deleted_at IS NULL
        AND t.status IN ('queued','dispatched','running')
      ORDER BY CASE t.status WHEN 'running' THEN 0 WHEN 'dispatched' THEN 1 ELSE 2 END, COALESCE(t.started_at,t.dispatched_at,t.created_at), t.rowid`).all(projectId) as Row[];
    return rows.map((row) => ({
      taskId: row.task_id,
      status: row.task_status,
      createdAt: row.task_created_at,
      dispatchedAt: row.dispatched_at ?? null,
      startedAt: row.started_at ?? null,
      agent: { id: row.agent_id, name: row.agent_name, provider: row.agent_provider, model: row.agent_model, status: row.agent_status },
      issue: { id: row.issue_id, title: row.issue_title, executionMode: row.execution_mode === "read_only" ? "read_only" : "change", branch: row.execution_mode === "read_only" ? row.base_branch ?? null : row.git_branch ?? null },
      workspace: { kind: !row.work_dir ? "pending" : row.source_path === row.work_dir ? "project_root" : "worktree", path: row.work_dir ?? null },
    }));
  }
  quotaForAgent(agentId: string): { planType: string; used: number; limit: number | null } {
    const row = this.sqlite.prepare("SELECT plan_type, quota_used, quota_limit FROM agent_quota WHERE agent_id=?").get(agentId) as Row | undefined;
    if (!row) return { planType: "unlimited", used: 0, limit: null };
    return { planType: row.plan_type, used: Number(row.quota_used), limit: row.quota_limit === null ? null : Number(row.quota_limit) };
  }
  incrementQuotaUsage(agentId: string, amount: number): void {
    if (amount <= 0) return;
    this.sqlite.prepare("UPDATE agent_quota SET quota_used=quota_used+?, updated_at=? WHERE agent_id=?").run(amount, timestamp(), agentId);
  }
  latestCompletedTask(agentId: string, issueId: string): Task | null {
    const row = this.sqlite.prepare("SELECT t.*, a.name agent_name, a.deleted_at agent_deleted_at, i.title issue_title FROM task t JOIN agent a ON a.id=t.agent_id JOIN issue i ON i.id=t.issue_id WHERE t.agent_id=? AND t.issue_id=? AND t.status='completed' ORDER BY t.completed_at DESC LIMIT 1").get(agentId, issueId) as Row | undefined;
    return row ? mapTask(row) : null;
  }
  updateAgentStatus(id: string, status: Agent["status"]): void { this.sqlite.prepare("UPDATE agent SET status=? WHERE id=?").run(status, id); }
  updateTaskStatus(id: string, status: TaskStatus, error: string | null = null): void {
    const column = status === "dispatched" ? "dispatched_at" : status === "running" ? "started_at" : ["completed", "failed", "cancelled"].includes(status) ? "completed_at" : null;
    this.sqlite.prepare(`UPDATE task SET status=?, error=COALESCE(?, error)${column ? `, ${column}=?` : ""} WHERE id=?`).run(...(column ? [status, error, timestamp(), id] : [status, error, id]));
    this.insertTaskEvents(id, [{ type: "task_lifecycle", payload: { status, ...(error ? { error } : {}) } }]);
    const orchestrationNode = this.sqlite.prepare("SELECT id,run_id FROM orchestration_node WHERE task_id=?").get(id) as Row | undefined;
    if (orchestrationNode && status === "completed") this.updateOrchestrationNode(orchestrationNode.id, { status: "review", reviewStatus: "pending" });
    if (orchestrationNode && ["failed", "cancelled"].includes(status)) {
      this.updateOrchestrationNode(orchestrationNode.id, { status: status === "failed" ? "failed" : "cancelled", reviewStatus: status === "failed" ? "failed" : "skipped", error });
      if (status === "failed") this.updateOrchestrationRun(orchestrationNode.run_id, { status: "blocked", phase: "review", summary: "Worker 执行失败，等待主 Agent 决策", error });
    }
    const task = this.sqlite.prepare("SELECT issue_id FROM task WHERE id=?").get(id) as Row | undefined;
    if (task) this.syncIssueProgress(task.issue_id);
  }
  saveTaskSession(id: string, sessionId: string | null, workDir: string): void { this.sqlite.prepare("UPDATE task SET session_id=?, work_dir=? WHERE id=?").run(sessionId, workDir, id); }
  recoverOrphans(): number {
    const now = timestamp();
    const active = this.sqlite.prepare("SELECT id FROM task WHERE deleted_at IS NULL AND status IN ('dispatched','running')").all() as Row[];
    const queuedNodeTasks = this.sqlite.prepare("SELECT t.id task_id,n.id node_id FROM task t JOIN orchestration_node n ON n.task_id=t.id WHERE t.deleted_at IS NULL AND t.status='queued' AND n.status='running'").all() as Row[];
    const recover = this.sqlite.transaction(() => {
      for (const task of active) {
        this.sqlite.prepare("UPDATE task SET status='failed', error='daemon restarted while task was active', completed_at=? WHERE id=?").run(now, task.id);
        this.sqlite.prepare("INSERT INTO task_event (id,task_id,event_type,payload,created_at) VALUES (?,?,?,?,?)").run(crypto.randomUUID(), task.id, "task_lifecycle", JSON.stringify({ status: "failed", error: "daemon restarted while task was active" }), now);
        const node = this.sqlite.prepare("SELECT id FROM orchestration_node WHERE task_id=?").get(task.id) as Row | undefined;
        if (node) {
          this.sqlite.prepare("UPDATE orchestration_node SET status='failed',review_status='failed',error=?,updated_at=? WHERE id=?").run("daemon restarted while task was active", now, node.id);
          const runLink = this.sqlite.prepare("SELECT run_id FROM orchestration_node WHERE id=?").get(node.id) as Row | undefined;
          const run = runLink ? this.sqlite.prepare("SELECT status FROM orchestration_run WHERE id=?").get(runLink.run_id) as Row | undefined : undefined;
          if (runLink && run && ["planning", "queued", "running"].includes(run.status)) this.sqlite.prepare("UPDATE orchestration_run SET status='blocked',phase='review',summary=?,error=?,updated_at=? WHERE id=?").run("Worker 状态已失效，等待主 Agent 决策", "daemon restarted while task was active", now, runLink.run_id);
        }
      }
      for (const task of queuedNodeTasks) {
        this.sqlite.prepare("UPDATE task SET status='cancelled', error='orchestration dispatch was interrupted; task will be recreated', completed_at=? WHERE id=?").run(now, task.task_id);
        this.sqlite.prepare("UPDATE orchestration_node SET status='ready',task_id=NULL,review_status='pending',error=NULL,updated_at=? WHERE id=?").run(now, task.node_id);
      }
      this.sqlite.prepare("UPDATE agent SET status='idle' WHERE status='working' AND deleted_at IS NULL").run();
    });
    recover();
    return active.length + queuedNodeTasks.length;
  }

  private assertAgentInWorkspace(agentId: string, workspaceId: string): void {
    const agent = this.sqlite.prepare("SELECT deleted_at FROM agent WHERE id=? AND workspace_id=?").get(agentId, workspaceId) as Row | undefined;
    if (!agent) throw new NotFoundError("当前工作区中不存在该 Agent");
    if (agent.deleted_at) throw new ConflictError("已删除 Agent 不能分配任务");
  }
  private normalizeProjectSourcePath(value: string | null | undefined): string | null {
    const candidate = value?.trim();
    if (!candidate) return null;
    if (!isAbsolute(candidate)) throw new ConflictError("项目代码目录必须使用绝对路径");
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) throw new ConflictError("项目代码目录不存在或不是文件夹");
    return realpathSync(candidate);
  }
  private listAgentGreetings(agentId: string): AgentGreetingRow[] {
    return this.sqlite.prepare("SELECT * FROM agent_greeting WHERE agent_id=? ORDER BY created_at, rowid").all(agentId) as AgentGreetingRow[];
  }
  private removeSafeWorkDirs(workDirs: string[]): number {
    if (this.path === ":memory:") return 0;
    const root = resolve(dirname(this.path), "workspaces");
    const actualRoot = existsSync(root) ? realpathSync(root) : root;
    let removed = 0;
    for (const candidate of new Set(workDirs)) {
      try {
        const target = resolve(candidate);
        const actualTarget = existsSync(target) ? realpathSync(target) : target;
        const fromRoot = relative(actualRoot, actualTarget);
        if (!fromRoot || fromRoot.startsWith("..") || isAbsolute(fromRoot)) continue;
        rmSync(actualTarget, { recursive: true, force: true });
        removed += 1;
      } catch {
        // Database deletion remains authoritative; unsafe or inaccessible paths are left untouched.
      }
    }
    return removed;
  }
  private insertTask(agentId: string, issueId: string, triggerCommentId: string | null, priority: number): string {
    const issue = this.getIssue(issueId);
    if (issue.deletedAt) throw new ConflictError("已删除 Issue 不能创建 Task");
    const id = crypto.randomUUID();
    this.sqlite.prepare("INSERT INTO task (id, agent_id, issue_id, status, priority, trigger_comment_id, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)").run(id, agentId, issueId, priority, triggerCommentId, timestamp());
    this.insertTaskEvents(id, [{ type: "task_lifecycle", payload: { status: "queued" } }]);
    this.syncIssueProgress(issueId);
    return id;
  }
  private syncIssueProgress(issueId: string): void {
    const issue = this.sqlite.prepare("SELECT workspace_id, project_id, status, deleted_at FROM issue WHERE id=?").get(issueId) as Row | undefined;
    if (!issue || issue.deleted_at || issue.status === "done" || issue.status === "cancelled") return;
    const rows = this.sqlite.prepare("SELECT status, COUNT(*) value FROM task WHERE issue_id=? AND deleted_at IS NULL GROUP BY status").all(issueId) as Row[];
    const counts = new Map(rows.map((row) => [String(row.status), Number(row.value)]));
    let next: IssueStatus | null = null;
    if ((counts.get("running") ?? 0) > 0 || (counts.get("dispatched") ?? 0) > 0) next = "in_progress";
    else if ((counts.get("queued") ?? 0) > 0) next = (counts.get("completed") ?? 0) > 0 ? "in_progress" : "todo";
    else if ((counts.get("completed") ?? 0) > 0) next = "in_review";
    else if ((counts.get("failed") ?? 0) > 0) next = "blocked";
    else if ((counts.get("cancelled") ?? 0) > 0) next = "todo";
    if (!next || next === issue.status) return;
    this.sqlite.prepare("UPDATE issue SET status=?, updated_at=? WHERE id=?").run(next, timestamp(), issueId);
    this.insertActivity(issue.workspace_id, issueId, "system", "daemon", "issue.progress_synced", { from: issue.status, to: next });
    if (issue.project_id) this.syncProjectProgress(issue.project_id);
  }
  private syncProjectProgress(projectId: string): void {
    const project = this.sqlite.prepare("SELECT workspace_id, status, deleted_at FROM project WHERE id=?").get(projectId) as Row | undefined;
    if (!project || project.deleted_at || project.status === "paused" || project.status === "cancelled") return;
    const rows = this.sqlite.prepare("SELECT status, COUNT(*) value FROM issue WHERE project_id=? AND deleted_at IS NULL AND status!='cancelled' GROUP BY status").all(projectId) as Row[];
    const total = rows.reduce((sum, row) => sum + Number(row.value), 0);
    if (!total) return;
    const counts = new Map(rows.map((row) => [String(row.status), Number(row.value)]));
    const allDone = (counts.get("done") ?? 0) === total;
    const hasStarted = rows.some((row) => row.status !== "backlog");
    const next = allDone ? "completed" : project.status === "completed" || hasStarted ? "in_progress" : "planned";
    if (next === project.status) return;
    this.sqlite.prepare("UPDATE project SET status=? WHERE id=?").run(next, projectId);
    this.insertActivity(project.workspace_id, null, "system", "daemon", "project.progress_synced", { projectId, from: project.status, to: next });
  }
  private insertActivity(workspaceId: string, issueId: string | null, actorType: string, actorId: string, action: string, metadata: unknown): void {
    this.sqlite.prepare("INSERT INTO activity_log (id, workspace_id, issue_id, actor_type, actor_id, action, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(crypto.randomUUID(), workspaceId, issueId, actorType, actorId, action, JSON.stringify(metadata), timestamp());
  }
  logActivity(workspaceId: string, issueId: string | null, actorType: string, actorId: string, action: string, metadata: unknown): void { this.insertActivity(workspaceId, issueId, actorType, actorId, action, metadata); }
}

function mapWorkspace(row: Row): Workspace { return { id: row.id, name: row.name, description: row.description ?? null, createdAt: row.created_at }; }
function mapProject(row: Row): Project { return { id: row.id, workspaceId: row.workspace_id, title: row.title, description: row.description ?? null, sourcePath: row.source_path ?? null, repositoryMode: row.repository_mode ?? null, baseBranch: row.base_branch ?? null, gitReady: Boolean(row.source_path && row.repository_mode && row.base_branch), status: row.status, leadType: row.lead_type ?? null, leadId: row.lead_id ?? null, createdAt: row.created_at, deletedAt: row.deleted_at ?? null, deletedByType: row.deleted_by_type ?? null, issueCount: Number(row.issue_count ?? 0), completedCount: Number(row.completed_count ?? 0) }; }
function mapAgent(row: Row): Agent { return { id: row.id, workspaceId: row.workspace_id, name: row.name, provider: row.provider, model: row.model, contextWindow: Number(row.context_window), instructions: row.instructions ?? null, taskAffinity: row.task_affinity ?? null, status: row.status, runtimeConfig: parseJson(row.runtime_config, {}), createdAt: row.created_at, deletedAt: row.deleted_at ?? null, isPrimary: Boolean(row.is_primary), quota: { planType: row.plan_type ?? "unlimited", quotaUsed: Number(row.quota_used ?? 0), quotaLimit: row.quota_limit === null || row.quota_limit === undefined ? null : Number(row.quota_limit) }, activeTaskCount: Number(row.active_task_count ?? 0) }; }
function mapPrimaryAgentConfig(row: Row): PrimaryAgentConfig {
  const discussion = parseJson<Partial<PrimaryAgentConfig["discussion"]>>(row.discussion_json, {});
  const planning = parseJson<Partial<PrimaryAgentConfig["planning"]>>(row.planning_json, {});
  const review = parseJson<Partial<PrimaryAgentConfig["review"]>>(row.review_json, {});
  const monitoring = parseJson<Partial<PrimaryAgentConfig["monitoring"]>>(row.monitoring_json, {});
  return {
    agentId: row.agent_id,
    systemContext: row.system_context || "负责理解需求、检查项目、制定方案、拆分 Issue、派发 Worker、监控执行、审查结果和最终验收。",
    skills: parseJson(row.skills_json, []),
    tools: parseJson(row.tools_json, {}),
    discussion: { requiredQuestions: [], cutoff: "项目路径、目标、范围和验收标准明确后进入执行", autoProceed: true, ...discussion },
    planning: { defaultConcurrency: "serial", requiredFields: ["title", "description", "priority", "agentId", "issueId"], ...planning },
    review: { nodeReview: "always", finalReview: true, maxRetries: 1, ...review },
    monitoring: { timeoutMinutes: 60, escalateAfterFailures: 2, pauseOnBlocked: true, ...monitoring },
    version: Number(row.version ?? 1),
    updatedAt: row.updated_at,
  };
}
function mapMainAgentToolCall(row: Row): MainAgentToolCall { return { id: row.id, messageId: row.message_id, name: row.name, arguments: parseJson(row.arguments_json, {}), result: parseJson(row.result_json, null), status: row.status, createdAt: row.created_at, completedAt: row.completed_at ?? null }; }
function mapChatToolCall(row: Row): ChatToolCall { return { id: row.id, messageId: row.message_id, name: row.name, arguments: parseJson(row.arguments_json, {}), result: parseJson(row.result_json, null), status: row.status, createdAt: row.created_at, completedAt: row.completed_at ?? null }; }
function defaultAgentRuntimeConfig(provider: AgentProvider): Record<string, string> { return { permissionMode: provider === "codex" ? "yolo" : "bypassPermissions" }; }
function mapIssue(row: Row): Issue { return { id: row.id, workspaceId: row.workspace_id, projectId: row.project_id ?? null, title: row.title, description: row.description ?? null, status: row.status, priority: row.priority, assigneeType: row.assignee_type ?? null, assigneeId: row.assignee_id ?? null, creatorType: row.creator_type, creatorId: row.creator_id, parentIssueId: row.parent_issue_id ?? null, position: Number(row.position ?? 0), dueDate: row.due_date ?? null, acceptanceCriteria: normalizeAcceptanceCriteria(parseJson<unknown[]>(row.acceptance_criteria, [])), executionMode: row.execution_mode === "read_only" ? "read_only" : "change", gitBranch: row.git_branch ?? null, gitWorktreePath: row.git_worktree_path ?? null, gitBaseCommit: row.git_base_commit ?? null, gitMergedCommit: row.git_merged_commit ?? null, gitMergedAt: row.git_merged_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at ?? null, deletedByType: row.deleted_by_type ?? null, assigneeName: row.assignee_name ?? null, projectTitle: row.project_title ?? null }; }
function mapIssueReview(row: Row): IssueReview { return { id: row.id, issueId: row.issue_id, taskId: row.task_id ?? null, retryTaskId: row.retry_task_id ?? null, decision: row.decision, criteria: parseJson<string[]>(row.criteria, []), evidence: parseJson<AcceptanceReviewSnapshot | null>(row.evidence_json, null), note: row.note ?? null, actorType: row.actor_type, actorId: row.actor_id, createdAt: row.created_at }; }
function mapComment(row: Row): Comment { return { id: row.id, issueId: row.issue_id, authorType: row.author_type, authorId: row.author_id, content: row.content, type: row.type, parentId: row.parent_id ?? null, createdAt: row.created_at, authorName: row.author_name ?? "AgentForge" }; }
function mapTask(row: Row): Task { return { id: row.id, agentId: row.agent_id, issueId: row.issue_id, status: row.status, priority: Number(row.priority ?? 0), triggerCommentId: row.trigger_comment_id ?? null, sessionId: row.session_id ?? null, workDir: row.work_dir ?? null, gitHeadBefore: row.git_head_before ?? null, gitHeadAfter: row.git_head_after ?? null, dispatchedAt: row.dispatched_at ?? null, startedAt: row.started_at ?? null, completedAt: row.completed_at ?? null, error: row.error ?? null, result: parseJson(row.result, null), createdAt: row.created_at, deletedAt: row.deleted_at ?? null, deletedByType: row.deleted_by_type ?? null, agentName: row.agent_name, agentDeletedAt: row.agent_deleted_at ?? null, issueTitle: row.issue_title }; }
function mapTaskEvent(row: Row): TaskEvent { return { id: row.id, taskId: row.task_id, eventType: row.event_type, payload: parseJson(row.payload, row.payload), createdAt: row.created_at }; }
function mapTaskGitCommit(row: Row): TaskGitCommit { return { id: row.id, taskId: row.task_id, commitSha: row.commit_sha, ordinal: Number(row.ordinal), subject: row.subject, authorName: row.author_name ?? null, authoredAt: row.authored_at ?? null, systemGenerated: Boolean(row.system_generated), createdAt: row.created_at }; }
function taskResultText(result: unknown): string | null {
  if (typeof result === "string" && result.trim()) return result.trim();
  if (!result || typeof result !== "object") return null;
  const value = result as Record<string, unknown>;
  for (const key of ["message", "summary", "text", "result"]) {
    if (typeof value[key] === "string" && value[key].trim()) return value[key].trim();
  }
  return null;
}
function mapGitOperation(row: Row): GitOperation { return { id: row.id, projectId: row.project_id, issueId: row.issue_id ?? null, taskId: row.task_id ?? null, kind: row.kind, status: row.status, cwd: row.cwd, command: parseJson<string[]>(row.command_json, []), stdout: row.stdout ?? null, stderr: row.stderr ?? null, headBefore: row.head_before ?? null, headAfter: row.head_after ?? null, createdAt: row.created_at, completedAt: row.completed_at ?? null }; }
function mapActivity(row: Row): Activity { return { id: row.id, workspaceId: row.workspace_id, issueId: row.issue_id ?? null, actorType: row.actor_type, actorId: row.actor_id, action: row.action, metadata: parseJson(row.metadata, {}), createdAt: row.created_at, actorName: row.actor_name, issueTitle: row.issue_title ?? null }; }

export * from "./schema.js";

function objectPayload(value: unknown): Record<string, unknown> { return value && typeof value === "object" ? value as Record<string, unknown> : {}; }
function maxTimestamp(left: string, right: string): string { return left.localeCompare(right) >= 0 ? left : right; }
function greetingEventCount(greeting: AgentGreetingRow): number { return 2 + (greeting.response ? 1 : 0) + (greeting.error ? 1 : 0); }
function greetingEvents(greeting: AgentGreetingRow): TaskEvent[] {
  const events: TaskEvent[] = [{
    id: `${greeting.id}:user`,
    taskId: greeting.id,
    eventType: "user_message",
    payload: { text: greeting.prompt, source: "agent_greeting_test" },
    createdAt: greeting.created_at,
  }];
  if (greeting.response) events.push({
    id: `${greeting.id}:response`,
    taskId: greeting.id,
    eventType: "message_chunk",
    payload: { text: greeting.response, source: "agent_greeting_test" },
    createdAt: greeting.created_at,
  });
  if (greeting.error) events.push({
    id: `${greeting.id}:error`,
    taskId: greeting.id,
    eventType: "error",
    payload: { message: greeting.error, source: "agent_greeting_test" },
    createdAt: greeting.created_at,
  });
  events.push({
    id: `${greeting.id}:result`,
    taskId: greeting.id,
    eventType: "greeting_result",
    payload: { ok: Boolean(greeting.ok), duration_ms: Number(greeting.duration_ms) },
    createdAt: greeting.created_at,
  });
  return events;
}
