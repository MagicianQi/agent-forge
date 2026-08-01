import type { Agent, AgentProvider, ChatMessage, ChatMentionDelivery, ChatRoutePreview, ChatToolCall, ChatTurn, MainAgentToolName } from "@agentforge/shared";
import { AgentForgeRepository, ConflictError } from "@agentforge/db";
import type { MainAgentRunner, MainAgentService } from "./main-agent.js";

const PROVIDERS: AgentProvider[] = ["claude", "codex"];

type PlannedTool = { name: MainAgentToolName | "search_chat_history"; arguments: Record<string, unknown> };
type PlannedMention = { agentId: string; reason?: string };
type PlannedChatResponse = { message: string; tools: PlannedTool[]; mentions: PlannedMention[]; memory: string | null };

const CHAT_TOOL_NAMES = new Set<PlannedTool["name"]>([
  "list_projects", "list_issues", "list_agents", "inspect_project", "inspect_issue", "create_project", "load_project",
  "create_issue", "update_issue", "assign_issue", "message_agent", "split_issue", "accept_issue", "reject_issue",
  "search_chat_history",
]);
const CONFIRMATION_TOOLS = new Set<PlannedTool["name"]>(["accept_issue", "reject_issue"]);

export interface ChatCoordinatorOptions {
  intervalMs?: number;
  maxToolRounds?: number;
  modelCatalog?: { list(provider: string): { id: string }[] };
}

export class ChatCoordinator {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private readonly intervalMs: number;
  private readonly maxToolRounds: number;
  private readonly modelCatalog: ChatCoordinatorOptions["modelCatalog"];

  constructor(
    private readonly repository: AgentForgeRepository,
    private readonly toolService: MainAgentService,
    private readonly runner: MainAgentRunner,
    private readonly emit: (type: string, data: unknown) => void = () => undefined,
    options: ChatCoordinatorOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 300;
    this.maxToolRounds = options.maxToolRounds ?? 4;
    this.modelCatalog = options.modelCatalog;
  }

  start(): void {
    if (this.timer) return;
    this.repository.recoverChatMentions();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.ticking) await new Promise((resolve) => setTimeout(resolve, 10));
  }

  submit(input: {
    roomId: string;
    content: string;
    mentionAgentIds?: string[];
    routing?: { mode: "auto" | "agents"; agentIds?: string[] };
    context?: { projectId?: string | null; issueId?: string | null; taskId?: string | null };
    replyToId?: string | null;
    issueId?: string | null;
  }): ChatTurn {
    const room = this.repository.getChatRoom(input.roomId);
    const taskId = nullableId(input.context?.taskId);
    const task = taskId ? this.repository.getTask(taskId, true) : null;
    const issueId = nullableId(input.context?.issueId) ?? nullableId(input.issueId) ?? task?.issueId ?? null;
    if (task && issueId !== task.issueId) throw new ConflictError("运行与 Issue 上下文不一致");
    if (issueId) {
      const issue = this.repository.getIssue(issueId);
      if (issue.workspaceId !== room.workspaceId || (room.projectId && issue.projectId !== room.projectId)) throw new ConflictError("Issue 不属于当前聊天室");
    }
    const projectId = nullableId(input.context?.projectId);
    if (projectId && projectId !== room.projectId) throw new ConflictError("项目上下文与当前聊天室不一致");
    const explicitAgentIds = [...new Set(input.routing?.mode === "agents" ? input.routing.agentIds ?? [] : input.mentionAgentIds ?? [])].slice(0, 3);
    if (explicitAgentIds.length) {
      const participantIds = new Set(this.repository.listChatParticipants(room.id).map((participant) => participant.agentId));
      for (const agentId of explicitAgentIds) {
        const agent = this.repository.getAgent(agentId);
        if (agent.workspaceId !== room.workspaceId || agent.deletedAt || agent.status === "offline") throw new ConflictError("只能 @ 当前工作区的可用 Agent");
      }
    }
    const message = this.repository.createChatMessage({
      roomId: room.id,
      authorType: "user",
      content: input.content,
      replyToId: nullableId(input.replyToId),
      issueId,
      taskId: task?.id ?? null,
      metadata: { projectId: room.projectId, routingMode: input.routing?.mode ?? (explicitAgentIds.length ? "agents" : "auto") },
    });
    const routing = this.resolveRouting(message, explicitAgentIds);
    if (room.kind === "project") {
      const participantIds = new Set(this.repository.listChatParticipants(room.id).map((participant) => participant.agentId));
      for (const agentId of routing.agentIds) {
        if (!participantIds.has(agentId)) {
          this.repository.addChatParticipant(room.id, agentId);
          this.emit("chat.participant.updated", { roomId: room.id, agentId });
        }
      }
    }
    if (routing.agentIds.length) {
      this.repository.queueChatMentions(message.id, routing.agentIds);
    }
    this.repository.updateChatMessage(message.id, { metadata: { ...message.metadata, routeReason: routing.reason, routedAgentIds: routing.agentIds } });
    const result = this.repository.getChatMessage(message.id);
    this.emit("chat.message.created", result);
    void this.tick();
    return { message: result, candidateAgents: null, route: this.routePreview(routing.agentIds, routing.reason, explicitAgentIds.length ? "agents" : "auto") };
  }

  preview(input: { roomId: string; content?: string; replyToId?: string | null; issueId?: string | null; taskId?: string | null; agentIds?: string[] }): ChatRoutePreview {
    const room = this.repository.getChatRoom(input.roomId);
    const taskId = nullableId(input.taskId);
    const task = taskId ? this.repository.getTask(taskId, true) : null;
    const replyToId = nullableId(input.replyToId);
    const synthetic = {
      id: "preview", roomId: room.id, content: input.content ?? "", replyToId,
      issueId: nullableId(input.issueId) ?? task?.issueId ?? null, taskId: task?.id ?? null, rootMessageId: replyToId ? this.repository.getChatMessage(replyToId).rootMessageId : "preview",
    } as ChatMessage;
    const route = this.resolveRouting(synthetic, input.agentIds ?? []);
    return this.routePreview(route.agentIds, route.reason, input.agentIds?.length ? "agents" : "auto");
  }

  async confirmTool(id: string): Promise<ChatToolCall> {
    const tool = this.repository.getChatToolCall(id);
    if (tool.status !== "awaiting_confirmation") throw new ConflictError("该操作已处理");
    const message = this.repository.getChatMessage(tool.messageId);
    const room = this.repository.getChatRoom(message.roomId);
    try {
      const result = tool.name === "search_chat_history"
        ? this.repository.searchChatHistory(room.id, requiredString(tool.arguments.search, "search"), Number(tool.arguments.limit ?? 20))
        : await this.toolService.executeTool(room.workspaceId, tool.name as MainAgentToolName, tool.arguments);
      const completed = this.repository.completeChatToolCall(id, result);
      this.emit("chat.tool.completed", completed);
      this.emit("chat.message.updated", this.repository.getChatMessage(message.id));
      return completed;
    } catch (error) {
      const failed = this.repository.completeChatToolCall(id, { error: error instanceof Error ? error.message : String(error) }, true);
      this.emit("chat.tool.failed", failed);
      return failed;
    }
  }

  cancelTool(id: string): ChatToolCall {
    const tool = this.repository.cancelChatToolCall(id);
    this.emit("chat.tool.cancelled", tool);
    this.emit("chat.message.updated", this.repository.getChatMessage(tool.messageId));
    return tool;
  }

  retry(messageId: string): ChatMessage {
    const message = this.repository.retryChatMessage(messageId);
    this.emit("chat.message.created", message);
    void this.tick();
    return message;
  }

  private resolveRouting(message: ChatMessage, explicit: string[]): { agentIds: string[]; reason: ChatRoutePreview["reason"] } {
    const room = this.repository.getChatRoom(message.roomId);
    const roomParticipants = this.repository.listChatParticipants(room.id).map((entry) => entry.agent).filter((agent) => !agent.deletedAt && agent.status !== "offline");
    const participants = roomParticipants.length || room.kind !== "project"
      ? roomParticipants
      : this.repository.listAgents(room.workspaceId).filter((agent) => !agent.deletedAt && agent.status !== "offline");
    const participantIds = new Set(participants.map((agent) => agent.id));
    // @Agent is an intent hint only. The primary Agent remains the sole execution entry point.
    const primary = participants.find((agent) => agent.isPrimary) ?? this.repository.listAgents(room.workspaceId).find((agent) => agent.isPrimary && !agent.deletedAt && agent.status !== "offline");
    if (primary) return { agentIds: [primary.id], reason: "primary" };
    return { agentIds: [], reason: "unavailable" };
  }

  private routePreview(agentIds: string[], reason: ChatRoutePreview["reason"], mode: ChatRoutePreview["mode"]): ChatRoutePreview {
    return {
      mode,
      agents: agentIds.map((id) => {
        const agent = this.repository.getAgent(id);
        return { id: agent.id, name: agent.name, provider: agent.provider, status: agent.status };
      }),
      reason,
    };
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const mention = this.repository.claimNextChatMention();
      if (!mention) return;
      await this.processMention(mention);
    } finally {
      this.ticking = false;
    }
    if (this.timer) void this.tick();
  }

  private async processMention(mention: ChatMentionDelivery): Promise<void> {
    const source = this.repository.getChatMessage(mention.messageId);
    const room = this.repository.getChatRoom(source.roomId);
    const agent = this.repository.getAgent(mention.agentId);
    if (agent.isPrimary) {
      try {
        const turn = await this.toolService.send(room.workspaceId, source.content);
        const response = this.repository.createChatMessage({ roomId: room.id, authorType: "agent", authorAgentId: agent.id, content: turn.assistant.content, replyToId: source.id, rootMessageId: source.rootMessageId, issueId: source.issueId, metadata: { orchestration: true, mainAgentMessageId: turn.assistant.id } });
        this.repository.copyMainAgentToolCallsToChatMessage(turn.assistant.id, response.id);
        const responseWithTools = this.repository.getChatMessage(response.id);
        this.repository.completeChatMention(mention.id, responseWithTools.id);
        this.emit("chat.message.created", responseWithTools);
        this.emit("chat.mention.updated", this.repository.getChatMention(mention.id));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failure = this.repository.createChatMessage({ roomId: room.id, authorType: "system", content: `主 Agent 回复失败：${message}`, replyToId: source.id, rootMessageId: source.rootMessageId, issueId: source.issueId, status: "failed", metadata: { orchestration: true } });
        this.repository.completeChatMention(mention.id, failure.id, message);
        this.emit("chat.message.created", failure);
        this.emit("chat.mention.updated", this.repository.getChatMention(mention.id));
      }
      return;
    }
    const active = this.repository.sqlite.prepare(
      "SELECT t.id,t.issue_id FROM task t WHERE t.agent_id=? AND t.deleted_at IS NULL AND t.status IN ('queued','dispatched','running') ORDER BY t.created_at LIMIT 1",
    ).get(agent.id) as { id: string; issue_id: string } | undefined;

    if (active) {
      if (source.issueId && active.issue_id === source.issueId) {
        const turn = this.repository.createAgentConversationMessage(room.workspaceId, agent.id, source.issueId, source.content);
        const response = this.repository.createChatMessage({
          roomId: room.id,
          authorType: "system",
          content: `补充指令已送达 ${agent.name} 的当前 Issue 执行会话。`,
          replyToId: source.id,
          rootMessageId: source.rootMessageId,
          issueId: source.issueId,
          taskId: turn.task.id,
          metadata: { delivery: "active_task", agentId: agent.id },
        });
        this.repository.completeChatMention(mention.id, response.id);
        this.emit("chat.message.created", response);
        this.emit("chat.mention.updated", this.repository.getChatMention(mention.id));
        return;
      }
      this.repository.requeueChatMention(mention.id);
      await new Promise((resolve) => setTimeout(resolve, Math.max(100, this.intervalMs)));
      return;
    }

    this.emit("chat.mention.updated", mention);
    const state = this.repository.getChatAgentState(room.id, agent.id);
    let sessionId = state.providerSessionId;
    let finalText = "";
    let memory = state.memorySummary;
    let plannedMentions: PlannedMention[] = [];
    let prompt = this.buildPrompt(room.id, source, agent, state.lastSeenSequence, memory);
    let responseDraft: ChatMessage | null = null;

    try {
      for (let round = 0; round < this.maxToolRounds; round += 1) {
        const result = await this.runner({ agent, prompt, sessionId, workDir: room.project?.sourcePath ?? process.cwd() });
        sessionId = result.sessionId ?? sessionId;
        const planned = parseChatResponse(result.text);
        finalText = planned.message || finalText || result.text;
        memory = planned.memory ?? memory;
        plannedMentions = planned.mentions;
        if (!planned.tools.length) break;
        if (!responseDraft) {
          responseDraft = this.repository.createChatMessage({
            roomId: room.id, authorType: "agent", authorAgentId: agent.id, content: finalText || "正在执行受控操作。",
            replyToId: source.id, rootMessageId: source.rootMessageId, issueId: source.issueId, status: "running",
            metadata: { parentMentionId: mention.id },
          });
          this.emit("chat.message.created", responseDraft);
        }
        const toolResults = [];
        let awaitingConfirmation = false;
        for (const plannedTool of planned.tools.slice(0, 8)) {
          const needsConfirmation = CONFIRMATION_TOOLS.has(plannedTool.name);
          const call = this.repository.createChatToolCall(responseDraft.id, plannedTool.name, plannedTool.arguments, needsConfirmation ? "awaiting_confirmation" : "running");
          this.emit("chat.tool.started", call);
          if (needsConfirmation) {
            awaitingConfirmation = true;
            toolResults.push({ name: plannedTool.name, ok: false, pendingConfirmation: true });
            continue;
          }
          try {
            const value = plannedTool.name === "search_chat_history"
              ? this.repository.searchChatHistory(room.id, requiredString(plannedTool.arguments.search, "search"), Number(plannedTool.arguments.limit ?? 20))
              : await this.toolService.executeTool(room.workspaceId, plannedTool.name, plannedTool.arguments);
            const completedCall = this.repository.completeChatToolCall(call.id, value);
            toolResults.push({ name: plannedTool.name, ok: true, result: value });
            this.emit("chat.tool.completed", completedCall);
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.repository.completeChatToolCall(call.id, { error: errorMessage }, true);
            toolResults.push({ name: plannedTool.name, ok: false, result: { error: errorMessage } });
            this.emit("chat.tool.failed", this.repository.getChatMessage(responseDraft.id));
          }
          this.emit("chat.message.updated", this.repository.getChatMessage(responseDraft.id));
        }
        if (awaitingConfirmation) break;
        prompt = `受控工具结果：${JSON.stringify(toolResults)}\n请继续，只输出约定 JSON；完成时 tools 为空。`;
      }

      const response = responseDraft
        ? this.repository.updateChatMessage(responseDraft.id, { content: finalText || "已处理。", status: "completed" })
        : this.repository.createChatMessage({
          roomId: room.id, authorType: "agent", authorAgentId: agent.id, content: finalText || "已处理。",
          replyToId: source.id, rootMessageId: source.rootMessageId, issueId: source.issueId,
          metadata: { parentMentionId: mention.id },
        });
      this.repository.completeChatMention(mention.id, response.id);
      this.repository.saveChatAgentState(room.id, agent.id, { providerSessionId: sessionId, lastSeenSequence: response.sequence, memorySummary: memory });
      this.emit(responseDraft ? "chat.message.updated" : "chat.message.created", response);
      this.emit("chat.mention.updated", this.repository.getChatMention(mention.id));
      // Worker handoffs are planned as orchestration nodes by the primary Agent;
      // chat mentions never create a second execution chain.
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (responseDraft) {
        this.repository.updateChatMessage(responseDraft.id, { content: finalText || `${agent.name} 回复失败。`, status: "failed", metadata: { ...responseDraft.metadata, error: message } });
        this.emit("chat.message.updated", this.repository.getChatMessage(responseDraft.id));
      }
      const failure = this.repository.createChatMessage({
        roomId: room.id, authorType: "system", content: `${agent.name} 回复失败：${message}`,
        replyToId: source.id, rootMessageId: source.rootMessageId, issueId: source.issueId,
        status: "failed", metadata: { failedAgentId: agent.id },
      });
      this.repository.completeChatMention(mention.id, failure.id, message);
      this.emit("chat.message.created", failure);
      this.emit("chat.mention.updated", this.repository.getChatMention(mention.id));
    }
  }

  private queueAgentHandoffs(message: ChatMessage, sourceAgent: Agent, mentions: PlannedMention[], hopCount: number): void {
    if (!mentions.length) return;
    if (hopCount > 6) return this.addLimitMessage(message, "Agent 接力已达到 6 层上限。");
    const replies = Number((this.repository.sqlite.prepare("SELECT COUNT(*) value FROM chat_message WHERE root_message_id=? AND author_type='agent'").get(message.rootMessageId) as { value: number }).value);
    if (replies >= 12) return this.addLimitMessage(message, "本轮对话已达到 12 次 Agent 回复上限。");
    const participants = this.repository.listChatParticipants(message.roomId);
    const resolved = mentions.slice(0, 3).flatMap((mention) => {
      const agent = participants.find((item) => item.agent.id === mention.agentId || item.agent.name.toLowerCase() === mention.agentId.toLowerCase())?.agent;
      if (!agent || agent.id === sourceAgent.id) return [];
      const repeated = this.repository.sqlite.prepare(`SELECT 1 FROM chat_mention cm JOIN chat_message m ON m.id=cm.message_id
        WHERE m.root_message_id=? AND m.author_agent_id=? AND cm.agent_id=? LIMIT 1`).get(message.rootMessageId, sourceAgent.id, agent.id);
      return repeated ? [] : [agent.id];
    });
    if (!resolved.length) return;
    this.repository.queueChatMentions(message.id, resolved, hopCount);
    this.emit("chat.message.updated", this.repository.getChatMessage(message.id));
  }

  private addLimitMessage(message: ChatMessage, content: string): void {
    const system = this.repository.createChatMessage({ roomId: message.roomId, authorType: "system", content, replyToId: message.id, rootMessageId: message.rootMessageId, status: "failed" });
    this.emit("chat.message.created", system);
  }

  private buildPrompt(roomId: string, source: ChatMessage, agent: Agent, lastSeenSequence: number, memory: string | null): string {
    const room = this.repository.getChatRoom(roomId);
    const recent = this.repository.listChatMessages(roomId, 70).filter((message) => message.sequence > Math.max(0, lastSeenSequence - 10));
    const missed = recent.filter((message) => message.sequence > lastSeenSequence);
    const thread = recent.filter((message) => message.rootMessageId === source.rootMessageId);
    const issues = this.repository.listIssues(room.workspaceId, room.projectId ? { projectId: room.projectId } : {}).slice(0, 40);
    const agents = this.repository.listChatParticipants(roomId).map(({ agent: participant }) => ({
      id: participant.id, name: participant.name, status: participant.status, taskAffinity: participant.taskAffinity,
    }));

    // 项目上下文压缩摘要（当 Agent 被分配到项目任务时注入）
    let projectContext = "";
    if (room.projectId) {
      const ctx = this.repository.getProjectContext(room.projectId);
      if (ctx.compressedSummary) {
        projectContext = `\n项目历史摘要（${ctx.messageCount} 条消息压缩）：\n${ctx.compressedSummary}\n`;
      }
    }

    // 主 Agent 全局视角（跨项目摘要）
    let globalContext = "";
    if (agent.isPrimary) {
      const allRooms = this.repository.listChatRooms(room.workspaceId).filter((r) => r.kind === "project" && r.lastMessageAt);
      const projectSummaries = allRooms.slice(0, 5).map((r) => {
        const ctx = r.projectId ? this.repository.getProjectContext(r.projectId) : null;
        return `- ${r.title}: ${ctx?.messageCount ?? 0} 条消息${ctx?.compressedSummary ? " — " + ctx.compressedSummary.slice(0, 100) : ""}`;
      });
      if (projectSummaries.length) {
        globalContext = `\n你负责的所有项目：\n${projectSummaries.join("\n")}\n`;
      }
      globalContext += "\n工作方式由你根据用户目标、上下文和当前状态自行判断；不要要求用户选择会话模式。\n";
    }

    return `你是 AgentForge 聊天室成员 ${agent.name}${agent.isPrimary ? "（主 Agent，负责编排和调度）" : ""}。这是只读对话环境；不能直接修改文件。需要正式修改时必须调用受控工具创建或指派 Issue。\n` +
      `只输出 JSON，不要 Markdown 围栏：{"message":"公开回复","tools":[],"mentions":[{"agentId":"ID或名称","reason":"原因"}],"memory":"仅供你下次使用的简短私有摘要"}。\n` +
      `tools 最多 8 个，可用：${[...CHAT_TOOL_NAMES].join(", ")}。mentions 最多 3 个，不可提及自己；只有确需另一 Agent 接力时才使用。\n` +
      `房间：${JSON.stringify({ id: room.id, kind: room.kind, title: room.title })}\n成员：${JSON.stringify(agents)}\n项目 Issues：${JSON.stringify(issues)}\n你的工作说明：${agent.instructions ?? "无"}\n你的私有摘要：${memory ?? "无"}\n` +
      `${projectContext}${globalContext}` +
      `未读消息：${JSON.stringify(missed.map(compactMessage))}\n当前线程：${JSON.stringify(thread.map(compactMessage))}\n当前消息：${JSON.stringify(compactMessage(source))}`;
  }
}

function parseChatResponse(text: string): PlannedChatResponse {
  const candidates = [text.trim(), text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as Record<string, unknown>;
      const tools = Array.isArray(value.tools) ? value.tools.flatMap((item) => {
        const record = objectValue(item);
        const name = String(record.name ?? "") as PlannedTool["name"];
        return CHAT_TOOL_NAMES.has(name) ? [{ name, arguments: objectValue(record.arguments) }] : [];
      }) : [];
      const mentions = Array.isArray(value.mentions) ? value.mentions.flatMap((item) => {
        const record = objectValue(item);
        return typeof record.agentId === "string" && record.agentId.trim() ? [{ agentId: record.agentId.trim(), reason: typeof record.reason === "string" ? record.reason : undefined }] : [];
      }).slice(0, 3) : [];
      return {
        message: typeof value.message === "string" ? value.message.trim() : "",
        tools,
        mentions,
        memory: typeof value.memory === "string" && value.memory.trim() ? value.memory.trim().slice(0, 12000) : null,
      };
    } catch { /* try the next candidate */ }
  }
  return { message: text.trim(), tools: [], mentions: [], memory: null };
}

function compactMessage(message: ChatMessage) {
  return { sequence: message.sequence, author: message.authorName, content: message.content, issueId: message.issueId, createdAt: message.createdAt };
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ConflictError(`缺少参数 ${field}`);
  return value.trim();
}

function nullableId(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
