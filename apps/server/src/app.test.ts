import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "@agentforge/db";
import { buildServer } from "./app.js";
import { parsePlannedResponse } from "./main-agent.js";
import { LocalModelCatalog, type ProviderModelCatalog } from "./model-catalog.js";

const servers: Awaited<ReturnType<typeof buildServer>>[] = [];
const directories: string[] = [];
afterEach(async () => { while (servers.length) await servers.pop()!.close(); while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true }); });
function diskRepository(): AgentForgeRepository { const directory = mkdtempSync(join(tmpdir(), "agentforge-api-")); directories.push(directory); return new AgentForgeRepository({ path: join(directory, "agentforge.db") }); }

const modelCatalog: ProviderModelCatalog = {
  list: (provider) => provider === "codex"
    ? [{ id: "gpt-5.6-sol", label: "GPT-5.6-Sol", description: null }]
    : [{ id: "minimax", label: "minimax · MiniMax-M3", description: "~/.claude/models/minimax.json" }],
  resolve: (provider, selection) => provider === "codex" ? { model: selection } : { settingsPath: `/models/${selection}.json` },
};

describe("AgentForge API", () => {
  it("parses Longcat controlled tool markup without leaking unsupported commands", () => {
    const parsed = parsePlannedResponse("<longcat_tool_call>list_agents <longcat_arg_key>search</longcat_arg_key> <longcat_arg_value>worker</longcat_arg_value></longcat_tool_call>");
    expect(parsed.tools).toEqual([{ name: "list_agents", arguments: { search: "worker" } }]);
    const blocked = parsePlannedResponse("<longcat_tool_call>Bash <longcat_arg_key>command</longcat_arg_key> <longcat_arg_value>rm -rf project</longcat_arg_value></longcat_tool_call>");
    expect(blocked.tools).toEqual([]);
    expect(blocked.message).not.toContain("rm -rf project");
  });

  it("gives the primary Agent project skills and execution-inspection tools", async () => {
    const repository = diskRepository();
    let round = 0;
    const app = await buildServer({
      repository, daemon: false, staticDir: false, logger: false, modelCatalog,
      mainAgentRunner: async () => {
        if (round++ === 0) return { text: JSON.stringify({ message: "先读取项目规范。", tools: [{ name: "list_skills", arguments: {} }] }), sessionId: "skill-session" };
        return { text: JSON.stringify({ message: "已读取规范。", tools: [{ name: "read_skill", arguments: { name: "e2e-testing" } }] }), sessionId: "skill-session" };
      },
    });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "总控", provider: "codex", model: "gpt-5.6-sol", isPrimary: true });
    const response = await app.inject({ method: "POST", url: "/api/v1/main-agent/messages", payload: { workspaceId: workspace.id, content: "规划一次浏览器测试" } });
    expect(response.statusCode).toBe(201);
    expect(response.json().assistant.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "list_skills", status: "completed", result: expect.arrayContaining([expect.objectContaining({ name: "e2e-testing" })]) }),
      expect.objectContaining({ name: "read_skill", status: "completed", result: expect.objectContaining({ name: "e2e-testing", content: expect.stringContaining("E2E") }) }),
    ]));
  });

  it("uses an explicitly mentioned room Agent to execute controlled workspace tools", async () => {
    const repository = diskRepository();
    let round = 0;
    const app = await buildServer({
      repository, daemon: true, staticDir: false, logger: false, modelCatalog,
      mainAgentRunner: async () => round++ === 0
        ? { text: JSON.stringify({ message: "我来创建。", tools: [{ name: "create_issue", arguments: { title: "主 Agent 创建的需求", executionMode: "read_only" } }] }), sessionId: "main-session" }
        : { text: JSON.stringify({ message: "Issue 已创建并进入待整理。", tools: [] }), sessionId: "main-session" },
    });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "规划 Agent", provider: "codex", model: "gpt-5.6-sol", isPrimary: true });
    const room = repository.ensureChatLobby(workspace.id);
    const response = await app.inject({ method: "POST", url: `/api/v1/chat/rooms/${room.id}/messages`, payload: { content: "创建一个只读需求", mentionAgentIds: [agent.id] } });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ message: { content: "创建一个只读需求", mentions: [{ agentId: agent.id, status: "queued" }] } });
    for (let attempt = 0; attempt < 80 && !repository.listIssues(workspace.id).length; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(repository.listIssues(workspace.id)).toEqual([expect.objectContaining({ title: "主 Agent 创建的需求", executionMode: "read_only" })]);
    for (let attempt = 0; attempt < 80 && !repository.listChatMessages(room.id).some((message) => message.authorType === "agent"); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const messages = (await app.inject({ method: "GET", url: `/api/v1/chat/rooms/${room.id}/messages` })).json();
    expect(messages).toEqual(expect.arrayContaining([expect.objectContaining({
      authorType: "agent",
      authorAgentId: agent.id,
      tools: [expect.objectContaining({ name: "create_issue", status: "completed", result: expect.objectContaining({ title: "主 Agent 创建的需求" }) })],
    })]));
  });

  it("queues a visible conversation instruction for an Issue Agent", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    repository.createAgent({ workspaceId: workspace.id, name: "总控", provider: "codex", model: "gpt-5.6-sol", isPrimary: true });
    const worker = repository.createAgent({ workspaceId: workspace.id, name: "执行者", provider: "codex", model: "gpt-5.6-sol" });
    const project = (await app.inject({ method: "POST", url: "/api/v1/projects", payload: { workspaceId: workspace.id, mode: "create", title: "Agent Chat" } })).json();
    const issue = (await app.inject({ method: "POST", url: "/api/v1/issues", payload: { workspaceId: workspace.id, projectId: project.id, title: "实现协作", assigneeId: worker.id } })).json();

    const response = await app.inject({ method: "POST", url: `/api/v1/agents/${worker.id}/messages`, payload: { workspaceId: workspace.id, issueId: issue.id, content: "先补充失败路径测试" } });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ user: { content: "先补充失败路径测试", deliveryState: "queued", issue: { id: issue.id }, agent: { id: worker.id } }, assistant: { status: "pending" }, task: { status: "queued" } });
    expect((await app.inject({ method: "GET", url: `/api/v1/main-agent?workspaceId=${workspace.id}` })).json()).toMatchObject({ participants: expect.arrayContaining([expect.objectContaining({ id: worker.id })]), messages: expect.arrayContaining([expect.objectContaining({ agentId: worker.id, issueId: issue.id })]) });
  });

  it("probes provider models only once per local day across server restarts", async () => {
    const directory = mkdtempSync(join(tmpdir(), "agentforge-daily-probe-")); directories.push(directory);
    const database = join(directory, "agentforge.db");
    const codexHome = join(directory, "codex");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "models_cache.json"), JSON.stringify({ models: [{ slug: "daily-model", display_name: "Daily", visibility: "list", priority: 1 }] }));
    let probeCalls = 0;
    const start = (now: Date) => buildServer({
      repository: new AgentForgeRepository({ path: database }),
      daemon: false,
      staticDir: false,
      logger: false,
      modelCatalog: new LocalModelCatalog({ codexHome, claudeModelsDir: join(directory, "missing-claude") }),
      modelProbe: async () => { probeCalls += 1; return { ok: true, message: "ok", error: null, durationMs: 1 }; },
      modelProbeNow: () => now,
    });

    const first = await start(new Date(2026, 6, 19, 9));
    expect(probeCalls).toBe(1);
    await first.close();
    const sameDay = await start(new Date(2026, 6, 19, 20));
    expect(probeCalls).toBe(1);
    expect((await sameDay.inject({ method: "GET", url: "/api/v1/providers/codex/models" })).json()).toMatchObject([{ id: "daily-model" }]);
    await sameDay.close();
    const nextDay = await start(new Date(2026, 6, 20, 8));
    expect(probeCalls).toBe(2);
    await nextDay.close();
  });

  it("runs the issue management loop", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog, agentTester: async () => ({ ok: true, message: "你好", error: null, durationMs: 12 }) });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agentResponse = await app.inject({ method: "POST", url: "/api/v1/agents", payload: { workspaceId: workspace.id, name: "builder", provider: "codex", model: "gpt-5.6-sol" } });
    expect(agentResponse.statusCode).toBe(201);
    const agent = agentResponse.json();
    expect(agent.quota.planType).toBe("unlimited");
    expect(agent.contextWindow).toBe(1_000_000);
    const projectResponse = await app.inject({ method: "POST", url: "/api/v1/projects", payload: { workspaceId: workspace.id, mode: "create", title: "完整交付" } });
    expect(projectResponse.statusCode).toBe(201);
    const issueResponse = await app.inject({ method: "POST", url: "/api/v1/issues", payload: { workspaceId: workspace.id, projectId: projectResponse.json().id, title: "实现 WebUI", priority: "high", assigneeId: agent.id } });
    expect(issueResponse.statusCode).toBe(201);
    expect(repository.listTasks({ issueId: issueResponse.json().id })).toHaveLength(1);
    expect(issueResponse.json().priority).toBe("high");
    expect(issueResponse.json().status).toBe("todo");
    const issueUpdate = await app.inject({ method: "PATCH", url: `/api/v1/issues/${issueResponse.json().id}`, payload: { acceptanceCriteria: ["自动化测试通过", "真实浏览器验收通过"] } });
    expect(issueUpdate.json().acceptanceCriteria).toHaveLength(2);
    const projectDetail = await app.inject({ method: "GET", url: `/api/v1/projects/${projectResponse.json().id}` });
    expect(projectDetail.statusCode).toBe(200);
    expect(projectDetail.json()).toMatchObject({ project: { title: "完整交付" }, activeTaskCount: 1, statusCounts: { todo: 1 }, issues: [{ id: issueResponse.json().id }] });
    const gitDetail = await app.inject({ method: "GET", url: `/api/v1/projects/${projectResponse.json().id}/git` });
    expect(gitDetail.statusCode).toBe(200);
    expect(gitDetail.json().activeWork).toEqual([expect.objectContaining({ status: "queued", agent: expect.objectContaining({ id: agent.id, name: "builder" }), issue: expect.objectContaining({ id: issueResponse.json().id }), workspace: { kind: "pending", path: null } })]);
    const modelsResponse = await app.inject({ method: "GET", url: "/api/v1/providers/codex/models" });
    expect(modelsResponse.json()).toEqual([{ id: "gpt-5.6-sol", label: "GPT-5.6-Sol", description: null }]);
    const testResponse = await app.inject({ method: "POST", url: `/api/v1/agents/${agent.id}/test` });
    expect(testResponse.json()).toMatchObject({ ok: true, message: "你好" });
    const greetingSessions = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions` });
    expect(greetingSessions.json()).toMatchObject({ total: 2, stats: { greetingCount: 1, successfulGreetings: 1 } });
    const greetingSummary = greetingSessions.json().items.find((item: { kind: string }) => item.kind === "greeting");
    expect(greetingSummary).toMatchObject({ kind: "greeting", issueTitle: "打招呼测试" });
    const greetingDetail = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions/${encodeURIComponent(greetingSummary.sessionKey)}` });
    expect(greetingDetail.json().transcript.map((item: { type: string }) => item.type)).toEqual(["message", "message", "greeting_result"]);
    const emptyJsonResponse = await app.inject({ method: "POST", url: `/api/v1/agents/${agent.id}/test`, headers: { "content-type": "application/json" } });
    expect(emptyJsonResponse.statusCode).toBe(400);
    expect(emptyJsonResponse.json().error.code).toBe("BAD_REQUEST");
  });

  it("returns consistent validation errors", async () => {
    const app = await buildServer({ repository: new AgentForgeRepository({ path: ":memory:" }), daemon: false, staticDir: false, logger: false, modelCatalog });
    servers.push(app);
    const response = await app.inject({ method: "POST", url: "/api/v1/issues", payload: {} });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("runs auditable issue acceptance and rejection actions", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "reviewer", provider: "codex", model: "gpt-5.6-sol" });
    const projectResponse = await app.inject({ method: "POST", url: "/api/v1/projects", payload: { workspaceId: workspace.id, mode: "create", title: "Acceptance" } });
    const project = projectResponse.json();
    const issueResponse = await app.inject({ method: "POST", url: "/api/v1/issues", payload: { workspaceId: workspace.id, projectId: project.id, title: "Review me", assigneeId: agent.id, acceptanceCriteria: ["失败态已验证"] } });
    const issue = issueResponse.json();
    const firstTask = repository.listTasks({ issueId: issue.id })[0]!;

    expect((await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/accept`, payload: {} })).statusCode).toBe(409);
    repository.updateTaskStatus(firstTask.id, "completed");
    const rejected = await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/reject`, payload: { feedback: "补齐失败态验证" } });
    expect(rejected.statusCode).toBe(201);
    expect(rejected.json()).toMatchObject({ issue: { status: "in_progress" }, task: { status: "queued" }, comment: { type: "status_change" } });
    expect((await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/reject`, payload: { feedback: "" } })).statusCode).toBe(400);

    repository.updateTaskStatus(rejected.json().task.id, "completed");
    expect((await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/accept`, payload: { note: "遗漏标准" } })).statusCode).toBe(409);
    const accepted = await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/accept`, payload: { note: "验收完成", criteria: ["失败态已验证"] } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ issue: { status: "done" }, task: null, comment: { type: "status_change" }, review: { decision: "accepted", criteria: ["失败态已验证"] } });
    expect((await app.inject({ method: "GET", url: `/api/v1/issues/${issue.id}` })).json().reviews).toHaveLength(2);
    expect(repository.getProject(project.id).status).toBe("completed");
  });

  it("requires typed evidence before Git acceptance and stores an immutable snapshot", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "evidence-reviewer", provider: "codex", model: "gpt-5.6-sol" });
    const project = (await app.inject({ method: "POST", url: "/api/v1/projects", payload: { workspaceId: workspace.id, mode: "create", title: "Evidence Acceptance" } })).json();
    const criteria = [
      { text: "功能可以使用", type: "functional" },
      { text: "自动化测试通过", type: "automated" },
      { text: "浏览器流程通过", type: "browser" },
      { text: "文案清晰", type: "manual" },
    ];
    const issue = (await app.inject({ method: "POST", url: "/api/v1/issues", payload: { workspaceId: workspace.id, projectId: project.id, title: "Evidence", assigneeId: agent.id, acceptanceCriteria: criteria } })).json();
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.insertTaskEvents(task.id, [
      { type: "tool_call", payload: { tool_call_id: "test-command", title: "pnpm test", kind: "execute", input: { command: "pnpm test" } } },
      { type: "tool_call_update", payload: { tool_call_id: "test-command", status: "completed", output: "42 passed" } },
      { type: "tool_call", payload: { tool_call_id: "browser-check", title: "browser navigate", kind: "browser", input: { url: "http://127.0.0.1" } } },
      { type: "tool_call_update", payload: { tool_call_id: "browser-check", status: "completed", output: "console errors: 0; failed requests: 0" } },
      { type: "message_chunk", payload: { text: "已逐条完成验收。" } },
    ]);
    repository.updateTaskStatus(task.id, "completed");

    const detail = (await app.inject({ method: "GET", url: `/api/v1/issues/${issue.id}/acceptance` })).json();
    expect(detail).toMatchObject({ task: { id: task.id }, criteria, blockers: [] });
    expect(detail.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "tool:test-command", kind: "command", status: "passed" }),
      expect.objectContaining({ id: "tool:browser-check", kind: "browser", status: "passed" }),
    ]));

    const invalid = await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/accept`, payload: { results: criteria.map((criterion: { text: string; type: string }) => ({ criterion, passed: true, evidenceIds: ["tool:other-task"], note: "checked" })) } });
    expect(invalid.statusCode).toBe(409);
    expect((repository.sqlite.prepare("SELECT COUNT(*) count FROM git_operation WHERE issue_id=? AND kind='issue.merge'").get(issue.id) as { count: number }).count).toBe(0);

    const results = criteria.map((criterion: { text: string; type: string }) => ({
      criterion,
      passed: true,
      evidenceIds: criterion.type === "automated" ? ["tool:test-command"] : criterion.type === "browser" ? ["tool:browser-check"] : [],
      note: criterion.type === "functional" || criterion.type === "manual" ? "人工核对实际结果符合预期" : "",
    }));
    const accepted = await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/accept`, payload: { note: "证据完整", results } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().review.evidence).toMatchObject({ taskId: task.id, results, evidence: [expect.any(Object), expect.any(Object)] });
  });

  it("serves agent history and enforces deleted agent read-only behavior", async () => {
    const repository = new AgentForgeRepository({ path: ":memory:" });
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog, agentTester: async () => ({ ok: true, message: "你好", error: null, durationMs: 1 }) });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "archive-me", provider: "codex", model: "gpt-5.6-sol" });
    const issue = repository.createIssue({ workspaceId: workspace.id, title: "Historical issue", assigneeId: agent.id });
    const task = repository.listTasks({ agentId: agent.id })[0]!;

    const blocked = await app.inject({ method: "DELETE", url: `/api/v1/agents/${agent.id}` });
    expect(blocked.statusCode).toBe(409);
    repository.insertTaskEvents(task.id, [{ type: "thinking", payload: { text: "considering" } }, { type: "raw_provider_event", payload: { raw: { type: "test" } } }]);
    repository.updateTaskStatus(task.id, "failed", "expected failure");
    const fallbackKey = `task:${task.id}`;

    const detail = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}` });
    expect(detail.statusCode).toBe(200);
    const sessions = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions?limit=1&offset=0` });
    expect(sessions.json()).toMatchObject({ total: 1, limit: 1, offset: 0, hasMore: false });
    const session = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions/${encodeURIComponent(fallbackKey)}` });
    expect(session.json()).toMatchObject({ eventCount: 4, rawEventCount: 1 });
    expect(session.json().transcript.map((item: { type: string }) => item.type)).toEqual(expect.arrayContaining(["thinking", "task_boundary"]));
    expect(JSON.stringify(session.json())).not.toContain("raw_provider_event");
    const debugEvents = await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions/${encodeURIComponent(fallbackKey)}/events?limit=1&offset=0&eventType=raw_provider_event` });
    expect(debugEvents.json()).toMatchObject({ total: 1, limit: 1, offset: 0, hasMore: false, items: [{ eventType: "raw_provider_event" }] });

    const removed = await app.inject({ method: "DELETE", url: `/api/v1/agents/${agent.id}` });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().deletedAt).toBeTruthy();
    expect(repository.getIssue(issue.id).assigneeId).toBeNull();
    expect((await app.inject({ method: "GET", url: `/api/v1/agents?workspaceId=${workspace.id}` })).json()).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/api/v1/agents?workspaceId=${workspace.id}&deleted=true` })).json()).toHaveLength(1);
    expect((await app.inject({ method: "PATCH", url: `/api/v1/agents/${agent.id}`, payload: { name: "nope" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/v1/agents/${agent.id}/test` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/v1/tasks/${task.id}/retry`, payload: {} })).statusCode).toBe(409);
    expect((await app.inject({ method: "PATCH", url: `/api/v1/issues/${issue.id}`, payload: { assigneeId: agent.id } })).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}/sessions/${encodeURIComponent(fallbackKey)}` })).statusCode).toBe(200);

    const restored = await app.inject({ method: "POST", url: `/api/v1/agents/${agent.id}/restore` });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ id: agent.id, status: "idle", deletedAt: null });
    expect((await app.inject({ method: "DELETE", url: `/api/v1/agents/${agent.id}/permanent` })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `/api/v1/agents/${agent.id}` })).statusCode).toBe(200);
    const permanentlyDeleted = await app.inject({ method: "DELETE", url: `/api/v1/agents/${agent.id}/permanent` });
    expect(permanentlyDeleted.statusCode).toBe(200);
    expect(permanentlyDeleted.json()).toMatchObject({ id: agent.id, permanentlyDeleted: true });
    expect((await app.inject({ method: "GET", url: `/api/v1/agents/${agent.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/v1/tasks/${task.id}` })).statusCode).toBe(404);
  });

  it("soft deletes, restores and permanently removes Project, Issue and Task records", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog }); servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "trash-worker", provider: "codex", model: "gpt-5.6-sol" });
    const projectResponse = await app.inject({ method: "POST", url: "/api/v1/projects", payload: { workspaceId: workspace.id, mode: "create", title: "Lifecycle Repo" } });
    const project = projectResponse.json();
    const issueResponse = await app.inject({ method: "POST", url: "/api/v1/issues", payload: { workspaceId: workspace.id, projectId: project.id, title: "Lifecycle Issue", assigneeId: agent.id } });
    const issue = issueResponse.json(); const task = repository.listTasks({ issueId: issue.id })[0]!;
    expect((await app.inject({ method: "DELETE", url: `/api/v1/projects/${project.id}` })).statusCode).toBe(409);
    repository.updateTaskStatus(task.id, "cancelled");
    expect((await app.inject({ method: "DELETE", url: `/api/v1/projects/${project.id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/v1/projects?workspaceId=${workspace.id}` })).json()).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/api/v1/projects?workspaceId=${workspace.id}&deleted=true` })).json()).toHaveLength(1);
    expect(repository.getIssue(issue.id)).toMatchObject({ deletedByType: "project" });
    expect((await app.inject({ method: "PATCH", url: `/api/v1/issues/${issue.id}`, payload: { title: "blocked" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/v1/projects/${project.id}/restore` })).statusCode).toBe(200);
    expect(repository.getIssue(issue.id).deletedAt).toBeNull();
    expect(repository.getTask(task.id).deletedAt).toBeNull();

    expect((await app.inject({ method: "DELETE", url: `/api/v1/tasks/${task.id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/v1/tasks?workspaceId=${workspace.id}&deleted=true` })).json()).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: `/api/v1/tasks/${task.id}/restore` })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/v1/issues/${issue.id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/restore` })).statusCode).toBe(200);
    repository.deleteTask(task.id);
    expect((await app.inject({ method: "DELETE", url: `/api/v1/tasks/${task.id}/permanent`, payload: {} })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/v1/tasks/${task.id}` })).statusCode).toBe(404);
  });

  it("serves operational run summaries and paginated debug events", async () => {
    const repository = diskRepository();
    const app = await buildServer({ repository, daemon: false, staticDir: false, logger: false, modelCatalog });
    servers.push(app);
    const workspace = repository.ensureDefaultWorkspace();
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "ops-runner", provider: "codex", model: "gpt-5.6-sol" });
    const issue = repository.createIssue({ workspaceId: workspace.id, title: "Inspect run", assigneeId: agent.id });
    const task = repository.listTasks({ issueId: issue.id })[0]!;
    repository.insertTaskEvents(task.id, [
      { type: "message_chunk", payload: { text: "执行结果清晰" } },
      { type: "raw_provider_event", payload: { noisy: true } },
    ]);

    const active = await app.inject({ method: "GET", url: `/api/v1/runs?workspaceId=${workspace.id}&scope=active` });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toEqual([expect.objectContaining({ taskId: task.id, issue: { id: issue.id, title: "Inspect run" } })]);
    repository.updateTaskStatus(task.id, "failed", "boom");
    expect((await app.inject({ method: "GET", url: `/api/v1/runs?workspaceId=${workspace.id}&scope=attention` })).json()).toEqual([expect.objectContaining({ status: "failed", error: "boom" })]);
    expect((await app.inject({ method: "GET", url: `/api/v1/runs/${task.id}` })).json()).toMatchObject({ resultSummary: "执行结果清晰", eventCount: 4 });
    const events = await app.inject({ method: "GET", url: `/api/v1/runs/${task.id}/events?limit=1&offset=0&eventType=raw_provider_event` });
    expect(events.json()).toMatchObject({ total: 1, hasMore: false, items: [{ eventType: "raw_provider_event" }] });
  });
});
