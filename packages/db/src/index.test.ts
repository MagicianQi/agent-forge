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
    expect((repository.sqlite.prepare("SELECT COUNT(*) count FROM schema_migrations").get() as { count: number }).count).toBe(11);
    repository.close();
  });
});

describe("agent soft deletion and history", () => {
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

describe("project delivery progress", () => {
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
