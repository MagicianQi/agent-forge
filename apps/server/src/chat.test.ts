import { afterEach, describe, expect, it } from "vitest";
import { AgentForgeRepository } from "@agentforge/db";
import { ChatCoordinator } from "./chat.js";
import { MainAgentService } from "./main-agent.js";
import { AgentForgeWorkflow } from "./workflow.js";
import { GitManager } from "./git-manager.js";

const coordinators: ChatCoordinator[] = [];
const repositories: AgentForgeRepository[] = [];
afterEach(async () => {
  while (coordinators.length) await coordinators.pop()!.stop();
  while (repositories.length) repositories.pop()!.close();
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
  it("runs explicit mentions sequentially and stores isolated provider sessions", async () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: `${name} 已回复`, tools: [], mentions: [], memory: `${name} memory` }));
    const first = repository.createAgent({ workspaceId: workspace.id, name: "规划", provider: "codex", model: "test" });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "实现", provider: "claude", model: "test" });
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    const turn = coordinator.submit({ roomId: room.id, content: "顺序检查", mentionAgentIds: [first.id, second.id] });
    await waitFor(() => repository.getChatMessage(turn.message.id).mentions.every((mention) => mention.status === "completed"));
    const messages = repository.listChatMessages(room.id);
    expect(messages.filter((message) => message.authorType === "agent").map((message) => message.authorName)).toEqual(["规划", "实现"]);
    expect(repository.getChatAgentState(room.id, first.id)).toMatchObject({ providerSessionId: "session-规划", memorySummary: "规划 memory" });
    expect(repository.getChatAgentState(room.id, second.id)).toMatchObject({ providerSessionId: "session-实现", memorySummary: "实现 memory" });
  });

  it("uses a stable available Agent when deterministic scores are tied", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    repository.createAgent({ workspaceId: workspace.id, name: "甲", provider: "codex", model: "test" });
    repository.createAgent({ workspaceId: workspace.id, name: "乙", provider: "claude", model: "test" });
    const room = repository.ensureChatLobby(workspace.id);
    const turn = coordinator.submit({ roomId: room.id, content: "请帮忙看一下" });
    expect(turn.message.status).toBe("queued");
    expect(turn.candidateAgents).toBeNull();
    expect(turn.route).toMatchObject({ mode: "auto", reason: "availability" });
    expect(turn.route.agents).toHaveLength(1);
    expect(repository.getChatMessage(turn.message.id).mentions).toHaveLength(1);
  });

  it("automatically joins an explicitly mentioned workspace Agent to a project room", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "项目 Agent", provider: "codex", model: "test" });
    const project = repository.createProject({ workspaceId: workspace.id, title: "项目聊天室" });
    const room = repository.ensureProjectChatRoom(project.id);
    expect(repository.listChatParticipants(room.id)).toHaveLength(0);
    const turn = coordinator.submit({ roomId: room.id, content: "@项目 Agent 请检查", mentionAgentIds: [agent.id] });
    expect(repository.listChatParticipants(room.id).map((participant) => participant.agentId)).toEqual([agent.id]);
    expect(turn.message.mentions[0]?.agentId).toBe(agent.id);
  });

  it("normalizes empty optional context values from HTTP validation", () => {
    const { repository, workspace, coordinator } = setup((name) => ({ message: name, tools: [], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "响应", provider: "codex", model: "test" });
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
    const first = repository.createAgent({ workspaceId: workspace.id, name: "规划", provider: "codex", model: "test" });
    const second = repository.createAgent({ workspaceId: workspace.id, name: "实现", provider: "codex", model: "test" });
    secondId = second.id;
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    coordinator.submit({ roomId: room.id, content: "规划后实现", mentionAgentIds: [first.id] });
    await waitFor(() => repository.listChatMessages(room.id).some((message) => message.authorAgentId === second.id));
    expect(repository.listChatMessages(room.id).filter((message) => message.authorType === "agent").map((message) => message.authorName)).toEqual(["规划", "实现"]);
  });

  it("pauses high-impact tools for confirmation and supports cancellation", async () => {
    const { repository, workspace, coordinator } = setup(() => ({ message: "准备验收", tools: [{ name: "accept_issue", arguments: { issueId: "issue-1" } }], mentions: [], memory: null }));
    const agent = repository.createAgent({ workspaceId: workspace.id, name: "审查", provider: "codex", model: "test" });
    const room = repository.ensureChatLobby(workspace.id);
    coordinator.start();
    coordinator.submit({ roomId: room.id, content: "验收", routing: { mode: "agents", agentIds: [agent.id] } });
    await waitFor(() => repository.listChatMessages(room.id).some((message) => message.tools[0]?.status === "awaiting_confirmation"));
    const tool = repository.listChatMessages(room.id).find((message) => message.tools.length)?.tools[0]!;
    expect(coordinator.cancelTool(tool.id).status).toBe("cancelled");
    expect(() => coordinator.cancelTool(tool.id)).toThrow("该操作已处理");
  });
});
