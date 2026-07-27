import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  AgentConversationMessageSchema, AgentCreateSchema, AgentSessionEventsQuerySchema, AgentSessionParamsSchema, AgentSessionsQuerySchema, AgentUpdateSchema, ChatHistoryQuerySchema, ChatMessageCreateSchema, ChatMessageParamsSchema, ChatMessagesQuerySchema, ChatModeUpdateSchema, ChatParticipantCreateSchema, ChatParticipantParamsSchema, ChatRoomParamsSchema, ChatRoomsQuerySchema, ChatRoutePreviewSchema, ChatToolParamsSchema, CommentCreateSchema, IssueCreateSchema,
  IssueAcceptSchema, IssueParamsSchema, IssueRejectSchema, IssueReorderSchema, IssueUpdateSchema, ProjectCreateSchema,
  ExecutionRunEventsQuerySchema, ExecutionRunsQuerySchema, GitHistoryQuerySchema, MainAgentMessageSchema, OrchestrationRunControlSchema, PrimaryAgentConfigSchema, PrimaryAgentSelectionSchema, ProjectPreflightSchema, ProjectUpdateSchema, ProviderParamsSchema, TaskRetrySchema, WorkspaceQuerySchema,
} from "@agentforge/shared";
import { AgentForgeRepository, ConflictError, NotFoundError } from "@agentforge/db";
import { AGENT_GREETING_PROMPT, testAgentAvailability, testProviderSelection, type AgentTestRunner } from "./agent-test.js";
import { EventHub } from "./events.js";
import { LocalModelCatalog, ModelUnavailableError, probeModelsDaily, type DailyModelProbeCache, type ProviderModelCatalog, type ProviderModelProbe } from "./model-catalog.js";
import { Orchestrator } from "./orchestrator.js";
import { GitConflictError, GitManager } from "./git-manager.js";
import { AgentForgeWorkflow } from "./workflow.js";
import { createMainAgentRunner, MainAgentService, type MainAgentRunner } from "./main-agent.js";
import { ChatCoordinator } from "./chat.js";

export interface BuildServerOptions {
  repository?: AgentForgeRepository;
  databasePath?: string;
  daemon?: boolean;
  staticDir?: string | false;
  logger?: boolean;
  modelCatalog?: ProviderModelCatalog;
  agentTester?: AgentTestRunner;
  modelProbe?: ProviderModelProbe;
  modelProbeNow?: () => Date;
  gitManager?: GitManager;
  mainAgentRunner?: MainAgentRunner;
}

export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const repository = options.repository ?? new AgentForgeRepository({ path: options.databasePath });
  const events = new EventHub();
  const modelCatalog = options.modelCatalog ?? new LocalModelCatalog();
  const agentTester = options.agentTester ?? testAgentAvailability;
  const modelProbe = options.modelProbe ?? ((provider, selection) => testProviderSelection(provider, selection, modelCatalog));
  const gitManager = options.gitManager ?? new GitManager(repository);
  const workflow = new AgentForgeWorkflow(repository, gitManager);
  const agentRunner = options.mainAgentRunner ?? createMainAgentRunner(modelCatalog);
  const mainAgent = new MainAgentService(repository, workflow, agentRunner, (type, data) => events.emit(type, data));
  const chat = new ChatCoordinator(repository, mainAgent, agentRunner, (type, data) => events.emit(type, data), { modelCatalog });
  repository.interruptRunningGitOperations();
  await gitManager.checkAvailable();
  await gitManager.reconcileLegacyWorktrees();
  const orchestrator = new Orchestrator(repository, events, {}, modelCatalog, gitManager);
  const app = Fastify({ logger: options.logger ?? true }).withTypeProvider<TypeBoxTypeProvider>();
  app.decorate("repository", repository);
  app.decorate("orchestrator", orchestrator);
  await app.register(cors, { origin: (origin, callback) => callback(null, !origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) });

  if (modelCatalog.probe) {
    const cacheKey = "provider-model-probe-daily-v1";
    const cached = repository.getRuntimeCache<DailyModelProbeCache>(cacheKey);
    const outcome = await probeModelsDaily(modelCatalog, modelProbe, cached, options.modelProbeNow?.() ?? new Date());
    if (outcome.cache && !outcome.fromCache) repository.setRuntimeCache(cacheKey, outcome.cache);
    if (outcome.fromCache) {
      app.log.info({ localDate: outcome.cache?.localDate, modelCount: outcome.results.filter((result) => result.ok).length }, "Provider model availability restored from daily cache");
    } else {
      for (const result of outcome.results) {
        const details = { provider: result.provider, model: result.selection, durationMs: result.durationMs, ...(result.error ? { error: result.error } : {}) };
        if (result.ok) app.log.info(details, "Provider model probe succeeded");
        else app.log.warn(details, "Provider model probe failed");
      }
    }
  }

  app.get("/api/v1/health", async () => ({ status: "ok", daemon: orchestrator.status }));
  app.get("/api/v1/workspaces", async () => repository.listWorkspaces());
  app.get("/api/v1/overview", { schema: { querystring: WorkspaceQuerySchema } }, async (request) => {
    const workspaceId = request.query.workspaceId ?? repository.ensureDefaultWorkspace().id;
    return repository.overview(workspaceId);
  });
  app.get("/api/v1/main-agent", { schema: { querystring: WorkspaceQuerySchema } }, async (request, reply) => {
    reply.header("Deprecation", "true").header("Link", '</api/v1/chat/rooms>; rel="successor-version"');
    const workspaceId = request.query.workspaceId ?? repository.ensureDefaultWorkspace().id;
    return { ...repository.getMainAgentWorkspace(workspaceId), orchestration: repository.getOrchestrationWorkspace(workspaceId) };
  });
  app.post("/api/v1/main-agent/messages", { schema: { body: MainAgentMessageSchema } }, async (request, reply) => {
    reply.header("Deprecation", "true").header("Link", '</api/v1/chat/rooms>; rel="successor-version"');
    const turn = await mainAgent.send(request.body.workspaceId, request.body.content);
    return reply.code(201).send(turn);
  });
  app.put("/api/v1/workspaces/:id/primary-agent", { schema: { params: IssueParamsSchema, body: PrimaryAgentSelectionSchema } }, async (request) => {
    const agent = repository.setPrimaryAgent(request.params.id, request.body.agentId);
    events.emit("agent.primary.updated", { workspaceId: request.params.id, agent });
    return agent;
  });
  app.get("/api/v1/workspaces/:id/primary-agent", { schema: { params: IssueParamsSchema } }, async (request) => repository.getPrimaryAgent(request.params.id));
  app.get("/api/v1/workspaces/:id/primary-agent/config", { schema: { params: IssueParamsSchema } }, async (request) => repository.getPrimaryAgentConfig(request.params.id));
  app.put("/api/v1/workspaces/:id/primary-agent/config", { schema: { params: IssueParamsSchema, body: PrimaryAgentConfigSchema } }, async (request) => {
    const config = repository.savePrimaryAgentConfig(request.params.id, request.body);
    events.emit("agent.primary.config.updated", { workspaceId: request.params.id, config });
    return config;
  });
  app.get("/api/v1/orchestration", { schema: { querystring: WorkspaceQuerySchema } }, async (request) => repository.getOrchestrationWorkspace(request.query.workspaceId ?? repository.ensureDefaultWorkspace().id));
  app.get("/api/v1/orchestration/runs", { schema: { querystring: WorkspaceQuerySchema } }, async (request) => repository.listOrchestrationRuns(request.query.workspaceId ?? repository.ensureDefaultWorkspace().id));
  app.get("/api/v1/orchestration/runs/:id", { schema: { params: IssueParamsSchema } }, async (request) => ({ run: repository.getOrchestrationRun(request.params.id), nodes: repository.listOrchestrationNodes(request.params.id) }));
  app.post("/api/v1/orchestration/runs/:id/control", { schema: { params: IssueParamsSchema, body: OrchestrationRunControlSchema } }, async (request) => {
    const run = repository.controlOrchestrationRun(request.params.id, request.body.action);
    events.emit("orchestration.run.updated", run);
    return run;
  });
  app.post("/api/v1/agents/:id/messages", { schema: { params: IssueParamsSchema, body: AgentConversationMessageSchema } }, async (request, reply) => {
    const turn = repository.createAgentConversationMessage(request.body.workspaceId, request.params.id, request.body.issueId, request.body.content);
    events.emit("agent.conversation.updated", { workspaceId: request.body.workspaceId, agentId: request.params.id, issueId: request.body.issueId, taskId: turn.task.id });
    events.emit("task.created", turn.task);
    return reply.code(201).send(turn);
  });
  app.get("/api/v1/chat/rooms", { schema: { querystring: ChatRoomsQuerySchema } }, async (request) => {
    const workspaceId = request.query.workspaceId ?? repository.ensureDefaultWorkspace().id;
    return repository.listChatRooms(workspaceId);
  });
  app.get("/api/v1/chat/rooms/:id/messages", { schema: { params: ChatRoomParamsSchema, querystring: ChatMessagesQuerySchema } }, async (request) => {
    return repository.listChatMessages(request.params.id, request.query.limit, request.query.before);
  });
  app.post("/api/v1/chat/rooms/:id/messages", { schema: { params: ChatRoomParamsSchema, body: ChatMessageCreateSchema } }, async (request, reply) => {
    const turn = chat.submit({ roomId: request.params.id, ...request.body, mentionAgentIds: request.body.mentionAgentIds ? [...request.body.mentionAgentIds] : undefined });
    return reply.code(201).send(turn);
  });
  app.get("/api/v1/chat/rooms/:id/route-preview", { schema: { params: ChatRoomParamsSchema, querystring: ChatRoutePreviewSchema } }, async (request) => {
    return chat.preview({ roomId: request.params.id, ...request.query });
  });
  app.post("/api/v1/chat/tools/:id/confirm", { schema: { params: ChatToolParamsSchema } }, async (request) => chat.confirmTool(request.params.id));
  app.post("/api/v1/chat/tools/:id/cancel", { schema: { params: ChatToolParamsSchema } }, async (request) => chat.cancelTool(request.params.id));
  app.post("/api/v1/chat/messages/:id/retry", { schema: { params: ChatMessageParamsSchema } }, async (request, reply) => {
    return reply.code(202).send(chat.retry(request.params.id));
  });
  app.get("/api/v1/chat/rooms/:id/participants", { schema: { params: ChatRoomParamsSchema } }, async (request) => repository.listChatParticipants(request.params.id));
  app.post("/api/v1/chat/rooms/:id/participants", { schema: { params: ChatRoomParamsSchema, body: ChatParticipantCreateSchema } }, async (request, reply) => {
    const participant = repository.addChatParticipant(request.params.id, request.body.agentId);
    events.emit("chat.participant.updated", participant);
    return reply.code(201).send(participant);
  });
  app.delete("/api/v1/chat/rooms/:id/participants/:agentId", { schema: { params: ChatParticipantParamsSchema } }, async (request, reply) => {
    repository.removeChatParticipant(request.params.id, request.params.agentId);
    events.emit("chat.participant.updated", { roomId: request.params.id, agentId: request.params.agentId, removed: true });
    return reply.code(204).send();
  });
  app.get("/api/v1/chat/rooms/:id/history", { schema: { params: ChatRoomParamsSchema, querystring: ChatHistoryQuerySchema } }, async (request) => {
    return repository.searchChatHistory(request.params.id, request.query.search, request.query.limit);
  });
  app.patch("/api/v1/chat/rooms/:id/mode", { schema: { params: ChatRoomParamsSchema, body: ChatModeUpdateSchema } }, async (request, reply) => {
    const room = repository.updateChatRoomMode(request.params.id, request.body.mode, request.body.state);
    events.emit("chat.message.updated", { roomId: room.id });
    return reply.code(200).send(room);
  });
  app.get("/api/v1/projects/:id/context", { schema: { params: IssueParamsSchema } }, async (request) => {
    return repository.getProjectContext(request.params.id);
  });

  app.get("/api/v1/issues", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const workspaceId = query.workspaceId ?? repository.ensureDefaultWorkspace().id;
    return repository.listIssues(workspaceId, query);
  });
  app.get("/api/v1/issues/:id", { schema: { params: IssueParamsSchema } }, async (request) => repository.getIssueDetail(request.params.id));
  app.get("/api/v1/issues/:id/acceptance", { schema: { params: IssueParamsSchema } }, async (request) => repository.getIssueAcceptance(request.params.id));
  app.post("/api/v1/issues", { schema: { body: IssueCreateSchema } }, async (request, reply) => {
    const issue = await workflow.createIssue(request.body);
    events.emit("issue.created", issue);
    return reply.code(201).send(issue);
  });
  app.patch("/api/v1/issues/:id", { schema: { params: IssueParamsSchema, body: IssueUpdateSchema } }, async (request) => {
    const issue = await workflow.updateIssue(request.params.id, request.body);
    events.emit("issue.updated", issue);
    return issue;
  });
  app.post("/api/v1/issues/reorder", { schema: { body: IssueReorderSchema } }, async (request) => {
    const issues = repository.reorderIssues(request.body.workspaceId, [...request.body.updates]);
    events.emit("issues.reordered", request.body);
    return issues;
  });
  app.post("/api/v1/issues/:id/comments", { schema: { params: IssueParamsSchema, body: CommentCreateSchema } }, async (request, reply) => {
    const result = repository.createComment(request.params.id, request.body.content, request.body.authorType, request.body.authorId);
    events.emit("comment.created", result);
    return reply.code(201).send(result);
  });
  app.post("/api/v1/issues/:id/accept", { schema: { params: IssueParamsSchema, body: IssueAcceptSchema } }, async (request) => {
    const result = await workflow.acceptIssue(request.params.id, request.body.note, [...(request.body.criteria ?? [])], request.body.results ? [...request.body.results] : undefined);
    events.emit("issue.accepted", result);
    return result;
  });
  app.post("/api/v1/issues/:id/reject", { schema: { params: IssueParamsSchema, body: IssueRejectSchema } }, async (request, reply) => {
    const result = repository.rejectIssue(request.params.id, request.body.feedback, request.body.failedCriteria ? [...request.body.failedCriteria] : []);
    events.emit("issue.rejected", result);
    events.emit("task.created", result.task);
    return reply.code(201).send(result);
  });

  app.get("/api/v1/projects", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    return repository.listProjects(query.workspaceId ?? repository.ensureDefaultWorkspace().id, query.deleted === "true");
  });
  app.get("/api/v1/projects/:id", { schema: { params: IssueParamsSchema } }, async (request) => repository.getProjectDetail(request.params.id));
  app.post("/api/v1/projects/preflight", { schema: { body: ProjectPreflightSchema } }, async (request) => gitManager.preflight(request.body.sourcePath));
  app.post("/api/v1/projects", { schema: { body: ProjectCreateSchema } }, async (request, reply) => {
    const project = await workflow.createProject(request.body); events.emit("project.created", project); return reply.code(201).send(project);
  });
  app.patch("/api/v1/projects/:id", { schema: { params: IssueParamsSchema, body: ProjectUpdateSchema } }, async (request) => {
    const project = repository.updateProject(request.params.id, request.body); events.emit("project.updated", project); return project;
  });
  app.get("/api/v1/projects/:id/git", { schema: { params: IssueParamsSchema, querystring: GitHistoryQuerySchema } }, async (request) => gitManager.projectGitDetail(repository.getProject(request.params.id), request.query.limit, request.query.offset));
  app.delete("/api/v1/projects/:id", { schema: { params: IssueParamsSchema } }, async (request) => { const project = repository.deleteProject(request.params.id); events.emit("project.deleted", project); return project; });
  app.post("/api/v1/projects/:id/restore", { schema: { params: IssueParamsSchema } }, async (request) => { const project = await workflow.restoreProject(request.params.id); events.emit("project.restored", project); return project; });
  app.delete("/api/v1/projects/:id/permanent", { schema: { params: IssueParamsSchema } }, async (request) => { const body = (request.body ?? {}) as { deleteRepository?: boolean; discardDirtyWorktrees?: boolean }; const result = await workflow.permanentlyDeleteProject(request.params.id, body); events.emit("project.permanently_deleted", result); return result; });

  app.delete("/api/v1/issues/:id", { schema: { params: IssueParamsSchema } }, async (request) => { const issue = repository.deleteIssue(request.params.id); events.emit("issue.deleted", issue); return issue; });
  app.post("/api/v1/issues/:id/restore", { schema: { params: IssueParamsSchema } }, async (request) => { const issue = await workflow.restoreIssue(request.params.id); events.emit("issue.restored", issue); return issue; });
  app.delete("/api/v1/issues/:id/permanent", { schema: { params: IssueParamsSchema } }, async (request) => { const body = (request.body ?? {}) as { discardDirtyWorktrees?: boolean }; const result = await workflow.permanentlyDeleteIssue(request.params.id, Boolean(body.discardDirtyWorktrees)); events.emit("issue.permanently_deleted", result); return result; });

  app.get("/api/v1/agents", async (request) => {
    const query = request.query as Record<string, string | undefined>;
    return repository.listAgents(query.workspaceId ?? repository.ensureDefaultWorkspace().id, query.deleted === "true");
  });
  app.get("/api/v1/agents/:id", { schema: { params: IssueParamsSchema } }, async (request) => repository.getAgent(request.params.id));
  app.get("/api/v1/agents/:id/sessions", { schema: { params: IssueParamsSchema, querystring: AgentSessionsQuerySchema } }, async (request) => repository.listAgentSessions(request.params.id, request.query.limit, request.query.offset));
  app.get("/api/v1/agents/:id/sessions/:sessionKey/events", { schema: { params: AgentSessionParamsSchema, querystring: AgentSessionEventsQuerySchema } }, async (request) => repository.listAgentSessionEvents(request.params.id, request.params.sessionKey, request.query.limit, request.query.offset, request.query.eventType));
  app.get("/api/v1/agents/:id/sessions/:sessionKey", { schema: { params: AgentSessionParamsSchema } }, async (request) => repository.getAgentSession(request.params.id, request.params.sessionKey));
  app.get("/api/v1/providers/:provider/models", { schema: { params: ProviderParamsSchema } }, async (request) => modelCatalog.list(request.params.provider));
  app.post("/api/v1/agents", { schema: { body: AgentCreateSchema } }, async (request, reply) => {
    modelCatalog.resolve(request.body.provider, request.body.model);
    const agent = repository.createAgent(request.body); events.emit("agent.created", agent); return reply.code(201).send(agent);
  });
  app.patch("/api/v1/agents/:id", { schema: { params: IssueParamsSchema, body: AgentUpdateSchema } }, async (request) => {
    const current = repository.getAgent(request.params.id);
    modelCatalog.resolve(request.body.provider ?? current.provider, request.body.model ?? current.model);
    const agent = repository.updateAgent(request.params.id, request.body); events.emit("agent.updated", agent); return agent;
  });
  app.post("/api/v1/agents/:id/test", { schema: { params: IssueParamsSchema } }, async (request) => {
    const agent = repository.getAgent(request.params.id);
    if (agent.deletedAt) throw new ConflictError("已删除 Agent 不能测试");
    const startedAt = Date.now();
    let result;
    try {
      result = await agentTester(agent, modelCatalog);
    } catch (error) {
      result = { ok: false, message: null, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startedAt };
    }
    const greetingId = repository.recordAgentGreeting(agent.id, AGENT_GREETING_PROMPT, result);
    events.emit("agent.greeting", { agentId: agent.id, greetingId, result });
    return result;
  });
  app.delete("/api/v1/agents/:id", { schema: { params: IssueParamsSchema } }, async (request) => {
    const agent = repository.deleteAgent(request.params.id);
    events.emit("agent.deleted", agent);
    return agent;
  });
  app.post("/api/v1/agents/:id/restore", { schema: { params: IssueParamsSchema } }, async (request) => {
    const agent = repository.restoreAgent(request.params.id);
    events.emit("agent.restored", agent);
    return agent;
  });
  app.delete("/api/v1/agents/:id/permanent", { schema: { params: IssueParamsSchema } }, async (request) => {
    const result = repository.permanentlyDeleteAgent(request.params.id);
    events.emit("agent.permanently_deleted", result);
    return result;
  });

  app.get("/api/v1/tasks", async (request) => repository.listTasks(request.query as Record<string, string | undefined>));
  app.get("/api/v1/tasks/:id", { schema: { params: IssueParamsSchema } }, async (request) => repository.getTask(request.params.id, true));
  app.post("/api/v1/tasks/:id/cancel", { schema: { params: IssueParamsSchema } }, async (request) => {
    const task = await orchestrator.cancel(request.params.id); events.emit("task.updated", task); return task;
  });
  app.post("/api/v1/tasks/:id/retry", { schema: { params: IssueParamsSchema, body: TaskRetrySchema } }, async (request, reply) => {
    const task = repository.retryTask(request.params.id, request.body.priority); events.emit("task.created", task); return reply.code(201).send(task);
  });
  app.delete("/api/v1/tasks/:id", { schema: { params: IssueParamsSchema } }, async (request) => { const task = repository.deleteTask(request.params.id); events.emit("task.deleted", task); return task; });
  app.post("/api/v1/tasks/:id/restore", { schema: { params: IssueParamsSchema } }, async (request) => { const task = repository.restoreTask(request.params.id); events.emit("task.restored", task); return task; });
  app.delete("/api/v1/tasks/:id/permanent", { schema: { params: IssueParamsSchema } }, async (request) => { const result = repository.permanentlyDeleteTask(request.params.id); events.emit("task.permanently_deleted", result); return result; });
  app.get("/api/v1/runs", { schema: { querystring: ExecutionRunsQuerySchema } }, async (request) => repository.listExecutionRuns(request.query.workspaceId, request.query.scope));
  app.get("/api/v1/runs/:id", { schema: { params: IssueParamsSchema } }, async (request) => repository.getExecutionRun(request.params.id));
  app.get("/api/v1/runs/:id/events", { schema: { params: IssueParamsSchema, querystring: ExecutionRunEventsQuerySchema } }, async (request) => repository.listExecutionRunEvents(request.params.id, request.query.limit, request.query.offset, request.query.eventType));
  app.get("/api/v1/daemon/status", async () => orchestrator.status);

  app.get("/api/v1/events", async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    const unsubscribe = events.subscribe((event) => reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
    const heartbeat = setInterval(() => reply.raw.write(": heartbeat\n\n"), 15000);
    request.raw.on("close", () => { clearInterval(heartbeat); unsubscribe(); });
  });

  app.setErrorHandler((error, _request, reply) => {
    const caught = error instanceof Error ? error : new Error(String(error));
    const validation = (error as { validation?: unknown }).validation;
    const suppliedStatus = (error as { statusCode?: unknown }).statusCode;
    const clientStatus = typeof suppliedStatus === "number" && suppliedStatus >= 400 && suppliedStatus < 500 ? suppliedStatus : null;
    const status = caught instanceof NotFoundError ? 404 : caught instanceof ConflictError ? 409 : caught instanceof ModelUnavailableError || validation ? 400 : clientStatus ?? 500;
    const code = caught instanceof GitConflictError ? "GIT_CONFLICT" : caught instanceof NotFoundError ? "NOT_FOUND" : caught instanceof ConflictError ? "CONFLICT" : caught instanceof ModelUnavailableError ? "MODEL_UNAVAILABLE" : validation ? "VALIDATION_ERROR" : clientStatus ? "BAD_REQUEST" : "INTERNAL_ERROR";
    if (status === 500) app.log.error(error);
    reply.status(status).send({ error: { code, message: status === 500 ? "服务器处理请求时发生错误" : caught.message, ...(validation ? { details: validation } : {}) } });
  });

  const bundledStaticDir = resolve(dirname(process.argv[1] ?? process.cwd()), "web");
  const workspaceStaticDir = resolve(process.cwd(), "apps/web/dist");
  const defaultStaticDir = existsSync(bundledStaticDir) ? bundledStaticDir : workspaceStaticDir;
  const staticDir = options.staticDir === false ? null : options.staticDir ?? defaultStaticDir;
  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "接口不存在" } });
      return reply.sendFile("index.html");
    });
  }

  app.addHook("onReady", async () => { if (options.daemon ?? true) { orchestrator.start(); chat.start(); } });
  app.addHook("onClose", async () => { await chat.stop(); await orchestrator.stop(); repository.close(); });
  return app;
}

declare module "fastify" {
  interface FastifyInstance { repository: AgentForgeRepository; orchestrator: Orchestrator }
}
