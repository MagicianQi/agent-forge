import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "./index.js";
import { migrations } from "./migrations.js";

const temporaryDirectories: string[] = [];
afterEach(() => { while (temporaryDirectories.length) rmSync(temporaryDirectories.pop()!, { recursive: true, force: true }); });

describe("legacy SQLite upgrade", () => {
  it("backs up and preserves Go-era records while backfilling quota", () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-migration-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "agentforge.db");
    const legacy = new Database(path);
    legacy.exec(migrations[0].sql);
    legacy.prepare("INSERT INTO workspace (id,name,created_at) VALUES ('w1','Legacy','2026-01-01 00:00:00')").run();
    legacy.prepare("INSERT INTO agent (id,workspace_id,name,provider,model,context_window,status,runtime_config,created_at) VALUES ('a1','w1','builder','codex','gpt-5',200000,'idle','{}','2026-01-01 00:00:00')").run();
    legacy.prepare("INSERT INTO issue (id,workspace_id,title,status,priority,creator_type,creator_id,created_at,updated_at) VALUES ('i1','w1','Keep me','todo','high','system','legacy','2026-01-01 00:00:00','2026-01-01 00:00:00')").run();
    legacy.close();

    const repository = new AgentForgeRepository({ path, seed: false });
    expect(repository.backupPath && existsSync(repository.backupPath)).toBe(true);
    expect(repository.getIssue("i1").title).toBe("Keep me");
    expect(repository.getAgent("a1").quota?.planType).toBe("unlimited");
    expect(repository.getAgent("a1").contextWindow).toBe(1_000_000);
    expect(repository.getAgent("a1").runtimeConfig).toEqual({ permissionMode: "yolo" });
    expect((repository.sqlite.prepare("SELECT COUNT(*) count FROM schema_migrations").get() as { count: number }).count).toBe(migrations.length);
    repository.close();
  });
});

describe("primary Agent orchestration", () => {
  it("switches the primary Agent atomically and persists structured configuration", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const first = repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "reviewer", provider: "codex", model: "test" });
    expect(repository.setPrimaryAgent(workspace.id, second.id).id).toBe(second.id);
    expect(repository.getPrimaryAgent(workspace.id)?.id).toBe(second.id);
    expect(repository.getAgent(first.id).isPrimary).toBe(false);
    const config = repository.savePrimaryAgentConfig(workspace.id, { systemContext: "严格审查", skills: ["e2e-testing"], tools: { accept_issue: "confirm" }, discussion: { requiredQuestions: ["验收标准"], cutoff: "目标明确", autoProceed: false }, planning: { defaultConcurrency: "serial", requiredFields: ["title"] }, review: { nodeReview: "always", finalReview: true, maxRetries: 2 }, monitoring: { timeoutMinutes: 30, escalateAfterFailures: 1, pauseOnBlocked: true } });
    expect(config).toMatchObject({ agentId: second.id, systemContext: "严格审查", skills: ["e2e-testing"], review: { maxRetries: 2 } });
  });

  it("keeps DAG dependencies ordered and dispatches only ready nodes", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const primary = repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const worker = repository.createAgent({ workspaceId: workspace.id, name: "worker", provider: "codex", model: "test" });
    const project = repository.createProject({ workspaceId: workspace.id, title: "DAG" });
    const issue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "执行节点" });
    const run = repository.createOrchestrationRun(workspace.id);
    const first = repository.createOrchestrationNode({ runId: run.id, title: "先分析", issueId: issue.id, agentId: worker.id, priority: 2 });
    const second = repository.createOrchestrationNode({ runId: run.id, title: "再实现", issueId: issue.id, agentId: worker.id, dependencies: [first.id] });
    expect(second.status).toBe("planned");
    expect(repository.dispatchReadyOrchestrationNodes(workspace.id)).toHaveLength(1);
    expect(repository.getOrchestrationNode(second.id).status).toBe("planned");
    repository.updateOrchestrationNode(first.id, { status: "completed", reviewStatus: "passed" });
    expect(repository.dispatchReadyOrchestrationNodes(workspace.id)).toHaveLength(1);
    expect(repository.getOrchestrationNode(second.id).status).toBe("running");
    expect(repository.getOrchestrationRun(run.id).primaryAgentId).toBe(primary.id);
  });

  it("supports discussion controls and removes completed runs from the active workspace state", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const run = repository.createOrchestrationRun(workspace.id);
    expect(repository.getOrchestrationWorkspace(workspace.id).activeRun?.id).toBe(run.id);
    expect(repository.controlOrchestrationRun(run.id, "pause").status).toBe("paused");
    expect(repository.controlOrchestrationRun(run.id, "advance")).toMatchObject({ status: "running", phase: "planning" });
    repository.updateOrchestrationRun(run.id, { status: "completed", phase: "completed", summary: "已完成" });
    expect(repository.getOrchestrationWorkspace(workspace.id).activeRun).toBeNull();
  });

  it("lets the primary Agent review and retry a failed orchestration node", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const worker = repository.createAgent({ workspaceId: workspace.id, name: "worker", provider: "codex", model: "test" });
    const project = repository.createProject({ workspaceId: workspace.id, title: "Review" });
    const issue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "需要审查" });
    const run = repository.createOrchestrationRun(workspace.id);
    const node = repository.createOrchestrationNode({ runId: run.id, title: "执行并审查", issueId: issue.id, agentId: worker.id });
    repository.updateOrchestrationNode(node.id, { status: "failed", error: "测试失败" });
    expect(repository.retryOrchestrationNode(node.id, "修正后重试")).toMatchObject({ status: "ready", retryCount: 1, reviewStatus: "pending", taskId: null });
    expect(repository.updateOrchestrationNode(node.id, { status: "completed", reviewStatus: "passed", result: "验收通过" })).toMatchObject({ status: "completed", reviewStatus: "passed", result: "验收通过" });
    repository.close();
  });

  it("requires task nodes to have an Issue and Worker Agent", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const run = repository.createOrchestrationRun(workspace.id);
    expect(() => repository.createOrchestrationNode({ runId: run.id, title: "缺少负责人" })).toThrow("Issue 和负责人 Agent");
    expect(repository.createOrchestrationNode({ runId: run.id, title: "讨论节点", type: "plan" })).toMatchObject({ type: "plan", issueId: null, agentId: null });
    repository.close();
  });

  it("moves a completed orchestration task into primary-Agent review", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const worker = repository.createAgent({ workspaceId: workspace.id, name: "worker", provider: "codex", model: "test" });
    const project = repository.createProject({ workspaceId: workspace.id, title: "Review transition" });
    const issue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "执行", assigneeId: worker.id });
    const run = repository.createOrchestrationRun(workspace.id);
    const node = repository.createOrchestrationNode({ runId: run.id, title: "执行", issueId: issue.id, agentId: worker.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.updateOrchestrationNode(node.id, { status: "running", taskId: task.id });
    expect(repository.getOrchestrationNodeByTask(task.id)).toMatchObject({ id: node.id, status: "running" });
    repository.updateOrchestrationNode(node.id, { status: "review", reviewStatus: "pending", result: "完成" });
    expect(repository.getOrchestrationNode(node.id)).toMatchObject({ status: "review", reviewStatus: "pending" });
    repository.close();
  });
});

describe("agent soft deletion and history", () => {
  it("persists a shared lobby while keeping Agent sessions isolated", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const first = repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "gpt-5.5", isPrimary: true });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "lead-2", provider: "claude", model: "vendor" });
    expect(first.isPrimary).toBe(true);
    expect(second.isPrimary).toBe(false);
    expect(repository.getPrimaryAgent(workspace.id)?.id).toBe(first.id);
    const lobby = repository.ensureChatLobby(workspace.id);
    expect(repository.listChatParticipants(lobby.id).map((item) => item.agentId)).toEqual(expect.arrayContaining([first.id, second.id]));
    const user = repository.createChatMessage({ roomId: lobby.id, authorType: "user", content: "列出项目" });
    repository.queueChatMentions(user.id, [second.id]);
    const mention = repository.claimNextChatMention()!;
    const assistant = repository.createChatMessage({ roomId: lobby.id, authorType: "agent", authorAgentId: second.id, content: "当前有一个项目。", replyToId: user.id });
    const call = repository.createChatToolCall(assistant.id, "list_projects", {});
    repository.completeChatToolCall(call.id, [{ title: "Demo" }]);
    repository.completeChatMention(mention.id, assistant.id);
    repository.saveChatAgentState(lobby.id, second.id, { providerSessionId: "session-chat", lastSeenSequence: assistant.sequence, memorySummary: "已检查项目" });
    expect(repository.listChatMessages(lobby.id)).toMatchObject([{ content: "列出项目" }, { content: "当前有一个项目。", tools: [{ name: "list_projects", status: "completed" }] }]);
    expect(repository.getChatAgentState(lobby.id, first.id).providerSessionId).toBeNull();
    expect(repository.getChatAgentState(lobby.id, second.id)).toMatchObject({ providerSessionId: "session-chat", memorySummary: "已检查项目" });
    repository.close();
  });

  it("creates Agents with provider-specific maximum permissions", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    expect(repository.createAgent({ workspaceId: workspace.id, name: "codex-max", provider: "codex", model: "gpt-5.5" }).runtimeConfig).toEqual({ permissionMode: "yolo" });
    expect(repository.createAgent({ workspaceId: workspace.id, name: "claude-max", provider: "claude", model: "vendor" }).runtimeConfig).toEqual({ permissionMode: "bypassPermissions" });
    repository.close();
  });

  it("blocks active deletion, then unassigns issues and preserves grouped history", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "historian", provider: "codex", model: "gpt-5.5" });
    const issue = repository.createIssue({ workspaceId: workspace.id, title: "Keep the timeline", assigneeId: agent.id });
    const task = repository.listTasks({ agentId: agent.id })[0]!;
    expect(() => repository.deleteAgent(agent.id)).toThrow("仍有排队或执行中的 Task");

    repository.updateTaskStatus(task.id, "running");
    repository.insertTaskEvents(task.id, [
      { type: "user_message", payload: { text: "hello" } },
      { type: "tool_call", payload: { tool_call_id: "tool-1", title: "Read" } },
      { type: "usage_update", payload: { total_tokens: 42 } },
    ]);
    repository.saveTaskSession(task.id, "session-1", "/tmp/preserved-workdir");
    repository.updateTaskStatus(task.id, "completed");
    const removed = repository.deleteAgent(agent.id);

    expect(removed.deletedAt).toBeTruthy();
    expect(removed.status).toBe("offline");
    expect(repository.getIssue(issue.id).assigneeId).toBeNull();
    expect(repository.listAgents(workspace.id)).toHaveLength(0);
    expect(repository.listAgents(workspace.id, true)).toHaveLength(1);
    expect(repository.getTask(task.id, true).events?.some((event) => event.eventType === "tool_call")).toBe(true);
    const sessions = repository.listAgentSessions(agent.id, 20, 0);
    expect(sessions).toMatchObject({ total: 1, hasMore: false, stats: { totalSessions: 1, totalTasks: 1, successfulTasks: 1, successRate: 100, toolCallCount: 1 } });
    expect(sessions.items[0]).toMatchObject({ sessionKey: "session-1", totalTokens: 42, taskCount: 1 });
    expect(repository.getAgentSession(agent.id, "session-1").transcript).toEqual(expect.arrayContaining([expect.objectContaining({ type: "message", role: "user", text: "hello" })]));
    expect(() => repository.retryTask(task.id)).toThrow("已删除 Agent");

    const replacement = repository.createAgent({ workspaceId: workspace.id, name: "historian", provider: "codex", model: "gpt-5.5" });
    expect(replacement.id).not.toBe(agent.id);
    repository.close();
  });

  it("uses task fallback sessions and paginates in newest-first order", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "fallback", provider: "codex", model: "gpt-5.5" });
    const firstIssue = repository.createIssue({ workspaceId: workspace.id, title: "First", assigneeId: agent.id });
    const first = repository.listTasks({ issueId: firstIssue.id })[0]!;
    repository.updateTaskStatus(first.id, "failed", "no session");
    const secondIssue = repository.createIssue({ workspaceId: workspace.id, title: "Second", assigneeId: agent.id });
    const second = repository.listTasks({ issueId: secondIssue.id })[0]!;
    repository.updateTaskStatus(second.id, "failed", "no session");

    const page = repository.listAgentSessions(agent.id, 1, 0);
    expect(page.total).toBe(2);
    expect(page.hasMore).toBe(true);
    expect(page.items[0]!.sessionKey).toBe(`task:${second.id}`);
    expect(repository.listAgentSessions(agent.id, 1, 1).items).toHaveLength(1);
    expect(repository.getAgentSession(agent.id, `task:${first.id}`).tasks[0]!.id).toBe(first.id);
    repository.close();
  });

  it("merges greeting tests into history and supports restore with name conflict protection", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "greeter", provider: "codex", model: "gpt-5.5" });
    const greetingId = repository.recordAgentGreeting(agent.id, "你好", { ok: true, message: "你好，我可以工作。", error: null, durationMs: 27 });

    const page = repository.listAgentSessions(agent.id);
    expect(page).toMatchObject({ total: 1, stats: { greetingCount: 1, successfulGreetings: 1, successRate: 100 } });
    expect(page.items[0]).toMatchObject({ kind: "greeting", sessionKey: `greeting:${greetingId}`, status: "completed", taskCount: 0 });
    expect(repository.getAgentSession(agent.id, `greeting:${greetingId}`)).toMatchObject({
      kind: "greeting",
      tasks: [],
      transcript: [
        { type: "message", role: "user", text: "你好" },
        { type: "message", role: "agent", text: "你好，我可以工作。" },
        { type: "greeting_result", ok: true, durationMs: 27 },
      ],
    });

    repository.deleteAgent(agent.id);
    const replacement = repository.createAgent({ workspaceId: workspace.id, name: "greeter", provider: "codex", model: "gpt-5.5" });
    expect(() => repository.restoreAgent(agent.id)).toThrow("已有同名 Agent");
    repository.updateAgent(replacement.id, { name: "greeter-2" });
    expect(repository.restoreAgent(agent.id)).toMatchObject({ id: agent.id, status: "idle", deletedAt: null });
    repository.close();
  });

  it("permanently deletes an archived agent and safe work directories", () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-hard-delete-"));
    temporaryDirectories.push(directory);
    const repository = new AgentForgeRepository({ path: join(directory, "agentforge.db") });
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "erase-me", provider: "codex", model: "gpt-5.5" });
    const issue = repository.createIssue({ workspaceId: workspace.id, title: "Disposable", assigneeId: agent.id });
    const task = repository.listTasks({ agentId: agent.id })[0]!;
    const workDir = join(directory, "workspaces", agent.id, task.id);
    mkdirSync(workDir, { recursive: true });
    repository.saveTaskSession(task.id, null, workDir);
    repository.updateTaskStatus(task.id, "completed");
    repository.recordAgentGreeting(agent.id, "你好", { ok: false, message: null, error: "不可用", durationMs: 5 });
    expect(() => repository.permanentlyDeleteAgent(agent.id)).toThrow("请先删除 Agent");
    repository.deleteAgent(agent.id);

    const result = repository.permanentlyDeleteAgent(agent.id);
    expect(result).toEqual({ id: agent.id, permanentlyDeleted: true, removedWorkDirCount: 1 });
    expect(existsSync(workDir)).toBe(false);
    expect(() => repository.getAgent(agent.id)).toThrow("Agent 不存在");
    expect(() => repository.getTask(task.id)).toThrow("Task 不存在");
    expect(repository.getIssue(issue.id).assigneeId).toBeNull();
    expect((repository.sqlite.prepare("SELECT COUNT(*) count FROM agent_greeting WHERE agent_id=?").get(agent.id) as { count: number }).count).toBe(0);
    repository.close();
  });
});

describe("execution runs", () => {
  it("separates active work from unresolved latest failures", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createProject({ workspaceId: workspace.id, title: "Runs" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "runner", provider: "codex", model: "gpt-5.5" });
    const activeIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Active", assigneeId: agent.id });
    const failedIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Failed", assigneeId: agent.id });
    const failedTask = repository.listTasks({ issueId: failedIssue.id })[0]!;
    repository.updateTaskStatus(failedTask.id, "failed", "boom");

    expect(repository.listExecutionRuns(workspace.id, "active")).toEqual([expect.objectContaining({ issue: { id: activeIssue.id, title: "Active" }, status: "queued" })]);
    expect(repository.listExecutionRuns(workspace.id, "attention")).toEqual([expect.objectContaining({ taskId: failedTask.id, error: "boom" })]);

    repository.sqlite.prepare("UPDATE project SET source_path='/tmp/agentforge-run-test', repository_mode='loaded', base_branch='main' WHERE id=?").run(project.id);
    repository.sqlite.prepare("UPDATE issue SET git_branch='agentforge/test-retry' WHERE id=?").run(failedIssue.id);
    const retry = repository.retryTask(failedTask.id);
    repository.updateTaskStatus(retry.id, "completed");
    expect(repository.listExecutionRuns(workspace.id, "attention")).toEqual([]);
    repository.close();
  });

  it("builds a readable run summary and paginated debug events", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "runner", provider: "codex", model: "gpt-5.5" });
    const issue = repository.createIssue({ workspaceId: workspace.id, title: "Summarize", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.insertTaskEvents(task.id, [
      { type: "message_chunk", payload: { text: "完成摘要" } },
      { type: "tool_call", payload: { tool_call_id: "tool-1", title: "pnpm test", input: { command: "pnpm test" } } },
      { type: "tool_call_update", payload: { tool_call_id: "tool-1", status: "completed", output: "12 passed" } },
      { type: "raw_provider_event", payload: { raw: true } },
    ]);
    repository.updateTaskStatus(task.id, "completed");

    expect(repository.getExecutionRun(task.id)).toMatchObject({ resultSummary: "完成摘要", tools: [{ name: "pnpm test", status: "completed", output: "12 passed" }], eventCount: 6 });
    const page = repository.listExecutionRunEvents(task.id, 2, 0, "raw_provider_event");
    expect(page).toMatchObject({ total: 1, hasMore: false, items: [{ eventType: "raw_provider_event" }] });
    expect(page.eventTypes).toContain("task_lifecycle");
    repository.close();
  });
});

describe("project delivery progress", () => {
  it("maps only active project work to agents, branches and real work directories", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createGitProject({ workspaceId: workspace.id, title: "Topology", sourcePath: "/tmp/agentforge-topology", repositoryMode: "loaded", baseBranch: "main" });
    const otherProject = repository.createGitProject({ workspaceId: workspace.id, title: "Other", sourcePath: "/tmp/agentforge-other", repositoryMode: "loaded", baseBranch: "trunk" });
    const agents = ["queued", "root", "tree", "done", "other"].map((name) => repository.createAgent({ workspaceId: workspace.id, name, provider: "codex", model: "gpt-5.5" }));
    const queuedIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Queued query", executionMode: "read_only", assigneeId: agents[0]!.id });
    const rootIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Root work", assigneeId: agents[1]!.id }, { branch: "agentforge/root", baseCommit: "aaa" });
    const treeIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Parallel work", assigneeId: agents[2]!.id }, { branch: "agentforge/tree", baseCommit: "aaa" });
    const doneIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Finished", assigneeId: agents[3]!.id }, { branch: "agentforge/done", baseCommit: "aaa" });
    repository.createIssue({ workspaceId: workspace.id, projectId: otherProject.id, title: "Elsewhere", assigneeId: agents[4]!.id }, { branch: "agentforge/other", baseCommit: "bbb" });
    const rootTask = repository.listTasks({ issueId: rootIssue.id })[0]!;
    const treeTask = repository.listTasks({ issueId: treeIssue.id })[0]!;
    const doneTask = repository.listTasks({ issueId: doneIssue.id })[0]!;
    repository.saveTaskSession(rootTask.id, null, project.sourcePath!);
    repository.updateTaskStatus(rootTask.id, "running");
    repository.saveTaskSession(treeTask.id, null, `${project.sourcePath}/.agentforge/worktrees/${treeIssue.id}`);
    repository.updateTaskStatus(treeTask.id, "dispatched");
    repository.updateTaskStatus(doneTask.id, "completed");

    expect(repository.listProjectActiveWork(project.id)).toEqual([
      expect.objectContaining({ taskId: rootTask.id, status: "running", agent: expect.objectContaining({ name: "root" }), issue: expect.objectContaining({ branch: "agentforge/root" }), workspace: { kind: "project_root", path: project.sourcePath } }),
      expect.objectContaining({ taskId: treeTask.id, status: "dispatched", agent: expect.objectContaining({ name: "tree" }), issue: expect.objectContaining({ branch: "agentforge/tree" }), workspace: { kind: "worktree", path: `${project.sourcePath}/.agentforge/worktrees/${treeIssue.id}` } }),
      expect.objectContaining({ status: "queued", agent: expect.objectContaining({ name: "queued" }), issue: expect.objectContaining({ executionMode: "read_only", branch: "main" }), workspace: { kind: "pending", path: null } }),
    ]);
    expect(repository.listProjectActiveWork(project.id).some((work) => work.issue.id === doneIssue.id || work.issue.id === queuedIssue.id && work.issue.branch !== "main")).toBe(false);
    repository.close();
  });

  it("syncs issue status from task lifecycle and summarizes project delivery", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createProject({ workspaceId: workspace.id, title: "Ship it" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "delivery-agent", provider: "codex", model: "gpt-5.5" });
    const completedIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Build", assigneeId: agent.id, acceptanceCriteria: ["tests pass"] });
    const completedTask = repository.listTasks({ issueId: completedIssue.id })[0]!;

    expect(repository.getIssue(completedIssue.id).status).toBe("todo");
    repository.updateTaskStatus(completedTask.id, "running");
    expect(repository.getIssue(completedIssue.id).status).toBe("in_progress");
    repository.updateTaskStatus(completedTask.id, "completed");
    expect(repository.getIssue(completedIssue.id).status).toBe("in_review");
    repository.updateIssue(completedIssue.id, { status: "done" });

    const blockedIssue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Broken", assigneeId: agent.id });
    const failedTask = repository.listTasks({ issueId: blockedIssue.id })[0]!;
    repository.updateTaskStatus(failedTask.id, "failed", "expected");
    expect(repository.getIssue(blockedIssue.id).status).toBe("blocked");

    const detail = repository.getProjectDetail(project.id);
    expect(detail).toMatchObject({ progressPercent: 50, activeTaskCount: 0, statusCounts: { done: 1, blocked: 1 } });
    expect(detail.issues.map((issue) => issue.id)).toEqual(expect.arrayContaining([completedIssue.id, blockedIssue.id]));

    expect(() => repository.retryTask(completedTask.id)).toThrow("尚未完成 Git 设置");
    expect(repository.getIssue(completedIssue.id).status).toBe("done");
    expect(repository.getProjectDetail(project.id).activeTaskCount).toBe(0);
    expect(repository.listActivity(workspace.id, blockedIssue.id).some((item) => item.action === "issue.progress_synced")).toBe(true);
    repository.close();
  });

  it("stores only valid absolute project source directories", () => {
    const sourceDirectory = mkdtempSync(join(tmpdir(), "agentforge-source-"));
    temporaryDirectories.push(sourceDirectory);
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createProject({ workspaceId: workspace.id, title: "Bound repo", sourcePath: sourceDirectory });
    expect(project.sourcePath).toBe(realpathSync(sourceDirectory));
    expect(repository.getProjectDetail(project.id).project.sourcePath).toBe(realpathSync(sourceDirectory));
    expect(() => repository.createProject({ workspaceId: workspace.id, title: "Relative", sourcePath: "./relative" })).toThrow("绝对路径");
    expect(() => repository.updateProject(project.id, { sourcePath: join(sourceDirectory, "missing") })).toThrow("不能修改 Git 仓库目录");
    repository.close();
  });

  it("accepts completed work or rejects it into a traced retry", () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const workspace = repository.ensureDefaultWorkspace();
    const project = repository.createProject({ workspaceId: workspace.id, title: "Review loop" });
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "review-agent", provider: "codex", model: "gpt-5.5" });
    const issue = repository.createIssue({ workspaceId: workspace.id, projectId: project.id, title: "Deliver feature", assigneeId: agent.id, acceptanceCriteria: ["自动化测试通过", "浏览器验收通过"] });
    const firstTask = repository.listTasks({ issueId: issue.id })[0]!;

    expect(repository.getProject(project.id).status).toBe("in_progress");
    expect(() => repository.acceptIssue(issue.id)).toThrow("只有待验收");
    repository.updateTaskStatus(firstTask.id, "completed");
    const rejected = repository.rejectIssue(issue.id, "缺少真实浏览器验收");
    expect(rejected.issue.status).toBe("in_progress");
    expect(rejected.task).toMatchObject({ status: "queued", triggerCommentId: rejected.comment.id, priority: 1 });
    expect(rejected.comment.content).toContain("缺少真实浏览器验收");

    repository.updateTaskStatus(rejected.task!.id, "completed");
    expect(() => repository.acceptIssue(issue.id, "尚未全部确认", ["自动化测试通过"])).toThrow("还有 1 条验收标准未确认");
    const accepted = repository.acceptIssue(issue.id, "自动化测试与浏览器流程均通过", ["自动化测试通过", "浏览器验收通过"]);
    expect(accepted.issue.status).toBe("done");
    expect(accepted.comment.content).toContain("自动化测试与浏览器流程均通过");
    expect(accepted.review).toMatchObject({ decision: "accepted", taskId: rejected.task!.id, criteria: ["自动化测试通过", "浏览器验收通过"] });
    expect(repository.listIssueReviews(issue.id)).toHaveLength(2);
    expect(repository.getProject(project.id).status).toBe("completed");
    expect(repository.listActivity(workspace.id, issue.id).map((item) => item.action)).toEqual(expect.arrayContaining(["issue.rejected", "issue.accepted"]));
    repository.close();
  });
});
