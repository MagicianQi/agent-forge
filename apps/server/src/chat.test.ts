import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "@agentforge/db";
import { ChatCoordinator } from "./chat.js";
import { MainAgentService } from "./main-agent.js";
import { AgentForgeWorkflow } from "./workflow.js";
import { GitManager } from "./git-manager.js";

const coordinators: ChatCoordinator[] = [];
const repositories: AgentForgeRepository[] = [];
const directories: string[] = [];
afterEach(async () => {
  while (coordinators.length) await coordinators.pop()!.stop();
  while (repositories.length) repositories.pop()!.close();
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

function setup(response: (agentName: string) => Record<string, unknown>) {
  const repository = new AgentForgeRepository({ path: ":memory:" }); repositories.push(repository);
  const workspace = repository.ensureDefaultWorkspace();
  const workflow = new AgentForgeWorkflow(repository, new GitManager(repository));
  const runner = async ({ agent }: { agent: { name: string } }) => ({ text: JSON.stringify(response(agent.name)), sessionId: `session-${agent.name}` });
  const tools = new MainAgentService(repository, workflow, runner);
  const coordinator = new ChatCoordinator(repository, tools, runner, () => undefined, { intervalMs: 5 }); coordinators.push(coordinator);
  return { repository, workspace, coordinator };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out");
}

describe("persistent multi-agent chat routing", () => {
  it("bootstraps an explicit project request into a load, exploration Issue and orchestration node", async () => {
    const repository = new AgentForgeRepository({ path: ":memory:" }); repositories.push(repository);
    const workspace = repository.ensureDefaultWorkspace();
    const primary = repository.createAgent({ workspaceId: workspace.id, name: "lead", provider: "codex", model: "test", isPrimary: true });
    const worker = repository.createAgent({ workspaceId: workspace.id, name: "explorer", provider: "codex", model: "test" });
    const root = mkdtempSync(join(tmpdir(), "agentforge-main-agent-")); directories.push(root);
    mkdirSync(root, { recursive: true }); writeFileSync(join(root, "README.md"), "video clone\n");
    execFileSync("git", ["init", "-b", "main", root], { stdio: "ignore" });
    execFileSync("git", ["-C", root, "add", "-A"], { stdio: "ignore" });
    execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"], { stdio: "ignore" });
    const workflow = new AgentForgeWorkflow(repository, new GitManager(repository));
    const runner = async ({ agent }: { agent: { id: string } }) => ({ text: JSON.stringify({ message: `${agent.id} 已开始执行探索`, tools: [] }), sessionId: "main-session" });
    const main = new MainAgentService(repository, workflow, runner);
    const turn = await main.send(workspace.id, `加载${root}项目，先探索实现方案，再实现代码`);
    const projects = repository.listProjects(workspace.id);
    const issues = repository.listIssues(workspace.id);
    const runs = repository.listOrchestrationRuns(workspace.id);
    expect(turn.assistant.status).toBe("completed");
    expect(projects).toHaveLength(1);
    expect(projects[0]?.sourcePath).toBe(realpathSync(root));
    expect(issues[0]).toMatchObject({ projectId: projects[0]?.id, executionMode: "read_only", assigneeId: worker.id });
    expect(repository.listOrchestrationNodes(runs[0]!.id)[0]).toMatchObject({ issueId: issues[0]?.id, agentId: worker.id, status: "ready" });
    expect((repository.sqlite.prepare("SELECT name FROM main_agent_tool_call WHERE message_id=? ORDER BY created_at").all(turn.assistant.id) as Array<{ name: string }>).map((row) => row.name)).toEqual(["load_project", "list_agents", "create_issue"]);
    expect(primary.isPrimary).toBe(true);
  });

  it("runs explicit mentions sequentially and stores isolated provider sessions", async () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: `${name} 已回复`, tools: [], mentions: [], memory: `${name} memory` }));
    const first = repository.createAgent({ workspaceId: workspace.id, name: "规划", provider: "codex", model: "test", isPrimary: true });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "实现", provider: "claude", model: "test" });
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    const turn = coordinator.submit({ roomId: room.id, content: "顺序检查", mentionAgentIds: [first.id, second.id] });
    await waitFor(() => repository.getChatMessage(turn.message.id).mentions.every((mention) => mention.status === "completed"));
    const messages = repository.listChatMessages(room.id);
    expect(messages.filter((message) => message.authorType === "agent").map((message) => message.authorName)).toEqual(["规划"]);
    expect(repository.getChatAgentState(room.id, first.id).providerSessionId).toBeNull();
    expect(repository.getChatAgentState(room.id, second.id).providerSessionId).toBeNull();
  });

  it("uses a stable available Agent when deterministic scores are tied", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    repository.createAgent({ workspaceId: workspace.id, name: "甲", provider: "codex", model: "test", isPrimary: true });
    repository.createAgent({ workspaceId: workspace.id, name: "乙", provider: "claude", model: "test" });
    const room = repository.ensureChatLobby(workspace.id);
    const turn = coordinator.submit({ roomId: room.id, content: "请帮忙看一下" });
    expect(turn.message.status).toBe("queued");
    expect(turn.candidateAgents).toBeNull();
    expect(turn.route).toMatchObject({ mode: "auto", reason: "primary" });
    expect(turn.route.agents).toHaveLength(1);
    expect(repository.getChatMessage(turn.message.id).mentions).toHaveLength(1);
  });

  it("automatically joins an explicitly mentioned workspace Agent to a project room", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "项目 Agent", provider: "codex", model: "test", isPrimary: true });
    const project = repository.createProject({ workspaceId: workspace.id, title: "项目聊天室" });
    const room = repository.ensureProjectChatRoom(project.id);
    expect(repository.listChatParticipants(room.id)).toHaveLength(0);
    const turn = coordinator.submit({ roomId: room.id, content: "@项目 Agent 请检查", mentionAgentIds: [agent.id] });
    expect(repository.listChatParticipants(room.id).map((participant) => participant.agentId)).toEqual([agent.id]);
    expect(turn.message.mentions[0]?.agentId).toBe(agent.id);
  });

  it("routes to a chosen Agent in the lobby without requiring an explicit participant row", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: `${name} 已回复`, tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "专属", provider: "codex", model: "test", isPrimary: true });
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    const turn = coordinator.submit({ roomId: room.id, content: "请处理这个", routing: { mode: "agents", agentIds: [agent.id] } });
    expect(turn.message.status).toBe("queued");
    expect(turn.route).toMatchObject({ mode: "agents", reason: "primary" });
    expect(turn.route.agents).toMatchObject([{ id: agent.id, name: agent.name }]);
    expect(turn.message.mentions).toHaveLength(1);
    expect(turn.message.mentions[0]?.agentId).toBe(agent.id);
  });

  it("normalizes empty optional context values from HTTP validation", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "响应", provider: "codex", model: "test", isPrimary: true });
    const room = repository.ensureChatLobby(workspace.id);
    const turn = coordinator.submit({
      roomId: room.id,
      content: "空上下文",
      routing: { mode: "agents", agentIds: [agent.id] },
      replyToId: "",
      context: { projectId: "", issueId: "", taskId: "" },
    });
    expect(turn.message).toMatchObject({ replyToId: null, issueId: null, taskId: null });
  });

  it("allows a structured Agent handoff without repeating a directed edge", async () => {
    let secondId = "";
    const { repository, workspace, coordinator } = setup((name) => name === "规划"
      ? { message: "交给实现继续", tools: [], mentions: [{ agentId: secondId }], memory: null }
      : { message: "实现完成", tools: [], mentions: [], memory: null });
    const first = repository.createAgent({ workspaceId: workspace.id, name: "规划", provider: "codex", model: "test", isPrimary: true });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "实现", provider: "codex", model: "test" });
    secondId = second.id;
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    coordinator.submit({ roomId: room.id, content: "规划后实现", mentionAgentIds: [first.id] });
    await waitFor(() => repository.listChatMessages(room.id).some((message) => message.authorAgentId === first.id));
    expect(repository.listChatMessages(room.id).filter((message) => message.authorType === "agent").map((message) => message.authorName)).toEqual(["规划"]);
  });

  it("routes high-impact requests through the primary Agent", async () => {
    const { repository, workspace, coordinator } = setup(() => ({ message: "已进入主 Agent 审查队列", tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "审查", provider: "codex", model: "test", isPrimary: true });
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    const turn = coordinator.submit({ roomId: room.id, content: "验收", routing: { mode: "agents", agentIds: [agent.id] } });
    await waitFor(() => repository.listChatMessages(room.id).some((message) => message.authorAgentId === agent.id));
    expect(repository.getChatMessage(turn.message.id).metadata.routeReason).toBe("primary");
  });
});
