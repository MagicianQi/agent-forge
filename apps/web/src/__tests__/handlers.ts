import { setupServer } from "msw/node";
import { http, HttpResponse, delay } from "msw";
import type {
  Workspace, Project, Agent, Issue, Task, Overview, IssueDetail, ProjectDetail,
  ProjectGitDetail, AgentSessionsPage, AgentSessionDetail, AgentSessionEventsPage,
  AgentSessionKind, TaskEvent, AgentTestResult, ProviderModelOption, IssueAcceptanceDetail,
  PermanentDeleteResult, AgentPermanentDeleteResult, ChatMentionDelivery, ChatMessage, ChatRoom, ExecutionRunDetail, ExecutionRunSummary, MainAgentMessage,
  OrchestrationWorkspace,
} from "@agentforge/shared";
import {
  makeWorkspace, makeProject, makeAgent, makeIssue, makeTask, makeOverview,
  makeIssueDetail, makeComment, makeActivity, makeProjectDetail, makeProjectGitDetail,
  makeAgentSessionsPage, makeAgentSessionSummary, makeAgentSessionDetail,
  makeTaskEvent, makeAgentTestResult, makeProviderModels, makeAcceptanceCriterion,
  makeIssueAcceptanceDetail, makeIssueReview, makeAcceptanceEvidence, uid,
} from "./fixtures.js";

const workspaces: Workspace[] = [makeWorkspace()];
const projects: Project[] = [];
const agents: Agent[] = [];
const issues: Issue[] = [];
const tasks: Task[] = [];
const comments: Record<string, ReturnType<typeof makeComment>[]> = {};
const activities: ReturnType<typeof makeActivity>[] = [];
const issueDetails: Record<string, IssueDetail> = {};
const projectDetails: Record<string, ProjectDetail> = {};
const projectGitDetails: Record<string, ProjectGitDetail> = {};
const agentSessions: Record<string, AgentSessionsPage> = {};
const sessionDetails: Record<string, AgentSessionDetail> = {};
const taskEvents: Record<string, TaskEvent[]> = {};
const acceptanceDetails: Record<string, IssueAcceptanceDetail> = {};
const mainAgentMessages: MainAgentMessage[] = [];
const chatMessages: ChatMessage[] = [];
const chatParticipantIds: Record<string, string[]> = {};
const providerModels: Record<string, ProviderModelOption[]> = { claude: makeProviderModels(), codex: makeProviderModels() };

function runSummary(task: Task): ExecutionRunSummary {
  const issue = issues.find((item) => item.id === task.issueId);
  const project = projects.find((item) => item.id === issue?.projectId);
  const agent = agents.find((item) => item.id === task.agentId);
  return {
    taskId: task.id, status: task.status, priority: task.priority, sessionId: task.sessionId,
    workDir: task.workDir, branch: issue?.gitBranch ?? null, createdAt: task.createdAt,
    dispatchedAt: task.dispatchedAt, startedAt: task.startedAt, completedAt: task.completedAt,
    error: task.error, deletedAt: task.deletedAt, deletedByType: task.deletedByType,
    issue: { id: task.issueId, title: task.issueTitle ?? issue?.title ?? "示例执行" },
    project: project ? { id: project.id, title: project.title } : null,
    agent: { id: task.agentId, name: task.agentName ?? agent?.name ?? "builder", provider: agent?.provider ?? "codex", model: agent?.model ?? "gpt-5.6-sol" },
  };
}

export function __resetStores(): void {
  workspaces.splice(0, workspaces.length, makeWorkspace());
  projects.splice(0);
  agents.splice(0);
  issues.splice(0);
  tasks.splice(0);
  for (const key of Object.keys(comments)) delete comments[key];
  activities.splice(0);
  for (const key of Object.keys(issueDetails)) delete issueDetails[key];
  for (const key of Object.keys(projectDetails)) delete projectDetails[key];
  for (const key of Object.keys(projectGitDetails)) delete projectGitDetails[key];
  for (const key of Object.keys(agentSessions)) delete agentSessions[key];
  for (const key of Object.keys(sessionDetails)) delete sessionDetails[key];
  for (const key of Object.keys(taskEvents)) delete taskEvents[key];
  for (const key of Object.keys(acceptanceDetails)) delete acceptanceDetails[key];
  mainAgentMessages.splice(0);
  chatMessages.splice(0);
  for (const key of Object.keys(chatParticipantIds)) delete chatParticipantIds[key];
}

export function __seedWorkspaces(items: Workspace[]): void { workspaces.splice(0, workspaces.length, ...items); }
export function __seedProjects(items: Project[]): void { projects.splice(0, projects.length, ...items); }
export function __seedAgents(items: Agent[]): void { agents.splice(0, agents.length, ...items); }
export function __seedIssues(items: Issue[]): void { issues.splice(0, issues.length, ...items); }
export function __seedTasks(items: Task[]): void { tasks.splice(0, tasks.length, ...items); }
export function __seedActivities(items: ReturnType<typeof makeActivity>[]): void { activities.splice(0, activities.length, ...items); }
export function __seedIssueDetail(id: string, detail: IssueDetail): void { issueDetails[id] = detail; }
export function __seedProjectDetail(id: string, detail: ProjectDetail): void { projectDetails[id] = detail; }
export function __seedProjectGitDetail(id: string, detail: ProjectGitDetail): void { projectGitDetails[id] = detail; }
export function __seedAgentSessions(id: string, page: AgentSessionsPage): void { agentSessions[id] = page; }
export function __seedSessionDetail(key: string, detail: AgentSessionDetail): void { sessionDetails[key] = detail; }
export function __seedTaskEvents(id: string, events: TaskEvent[]): void { taskEvents[id] = events; }
export function __seedAcceptanceDetail(id: string, detail: IssueAcceptanceDetail): void { acceptanceDetails[id] = detail; }
export function __seedMainAgentMessages(items: MainAgentMessage[]): void { mainAgentMessages.splice(0, mainAgentMessages.length, ...items); }
export function __seedChatMessages(items: ChatMessage[]): void { chatMessages.splice(0, chatMessages.length, ...items); }

function makeAcceptanceDetail(issue: Issue): IssueAcceptanceDetail {
  const criteria = issue.acceptanceCriteria.length > 0 ? issue.acceptanceCriteria : [makeAcceptanceCriterion()];
  const evidence = criteria.flatMap((c) => [
    makeAcceptanceEvidence({ id: "ev-" + c.text, title: c.text + " 证据", kind: c.type === "automated" ? "command" : c.type === "browser" ? "browser" : "git" }),
  ]);
  return makeIssueAcceptanceDetail({ issueId: issue.id, criteria, evidence, recommendations: Object.fromEntries(criteria.map((c) => [c.text, evidence.filter((e) => e.title.includes(c.text)).map((e) => e.id)])) });
}

function notFound(resource: string) {
  return HttpResponse.json({ error: { code: "NOT_FOUND", message: resource + " 不存在" } }, { status: 404 });
}

function validationError(message: string) {
  return HttpResponse.json({ error: { code: "VALIDATION_ERROR", message } }, { status: 400 });
}

function conflict(message: string) {
  return HttpResponse.json({ error: { code: "CONFLICT", message } }, { status: 409 });
}

export const handlers = [
  http.get("/api/v1/health", () => HttpResponse.json({ status: "ok", daemon: { running: false, activeTasks: 0, intervalMs: 3000 } })),
  http.get("/api/v1/workspaces", () => HttpResponse.json(workspaces)),

  http.get("/api/v1/overview", () => {
    const statusCounts = { backlog: 0, todo: 0, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 };
    for (const issue of issues) if (!issue.deletedAt) statusCounts[issue.status] += 1;
    return HttpResponse.json(makeOverview({
      counts: {
        openIssues: issues.filter((i) => !i.deletedAt && i.status !== "done" && i.status !== "cancelled").length,
        runningTasks: tasks.filter((t) => !t.deletedAt && (t.status === "running" || t.status === "dispatched")).length,
        activeAgents: agents.filter((a) => !a.deletedAt && a.status !== "offline").length,
        projects: projects.filter((p) => !p.deletedAt).length,
      },
      issueStatusCounts: statusCounts,
      recentActivity: activities.slice(0, 8),
      recentTasks: tasks.filter((t) => !t.deletedAt).slice(0, 5),
    }));
  }),

  http.get("/api/v1/main-agent", () => HttpResponse.json({ agent: agents.find((agent) => agent.isPrimary && !agent.deletedAt) ?? null, participants: agents.filter((agent) => !agent.deletedAt), messages: mainAgentMessages })),
  http.get("/api/v1/orchestration", () => HttpResponse.json<OrchestrationWorkspace>({ primaryAgent: agents.find((agent) => agent.isPrimary && !agent.deletedAt) ?? null, config: null, activeRun: null, nodes: [] })),
  http.post("/api/v1/main-agent/messages", async ({ request }) => {
    const body = await request.json() as { workspaceId: string; content: string };
    const agent = agents.find((item) => item.isPrimary && !item.deletedAt);
    if (!agent) return conflict("请先在 Agents 页面设置一个主 Agent");
    const common = { workspaceId: body.workspaceId, agentId: agent.id, error: null, issueId: null, taskId: null, deliveryState: null, agent: { id: agent.id, name: agent.name, isPrimary: true }, issue: null, tools: [] };
    const user: MainAgentMessage = { ...common, id: uid("main-user"), role: "user", content: body.content, status: "completed", sessionId: null, createdAt: "2026-07-21T09:00:00.000Z" };
    const assistant: MainAgentMessage = { ...common, id: uid("main-assistant"), role: "assistant", content: "已通过工作区工具处理。", status: "completed", sessionId: "main-session", createdAt: "2026-07-21T09:00:01.000Z" };
    mainAgentMessages.push(user, assistant);
    return HttpResponse.json({ user, assistant }, { status: 201 });
  }),
  http.post("/api/v1/agents/:id/messages", async ({ request, params }) => {
    const body = await request.json() as { workspaceId: string; issueId: string; content: string };
    const agent = agents.find((item) => item.id === params.id);
    const issue = issues.find((item) => item.id === body.issueId);
    if (!agent || !issue) return conflict("Agent 或 Issue 不存在");
    const task = makeTask({ id: uid("conversation-task"), agentId: agent.id, agentName: agent.name, issueId: issue.id, issueTitle: issue.title, status: "queued" });
    tasks.push(task);
    const common = { workspaceId: body.workspaceId, agentId: agent.id, error: null, issueId: issue.id, taskId: task.id, agent: { id: agent.id, name: agent.name, isPrimary: false }, issue: { id: issue.id, title: issue.title }, tools: [] };
    const user: MainAgentMessage = { ...common, id: uid("worker-user"), role: "user", content: body.content, status: "completed", sessionId: null, deliveryState: "queued", createdAt: "2026-07-21T09:00:00.000Z" };
    const assistant: MainAgentMessage = { ...common, id: uid("worker-assistant"), role: "assistant", content: "", status: "pending", sessionId: null, deliveryState: "queued", createdAt: "2026-07-21T09:00:00.000Z" };
    mainAgentMessages.push(user, assistant);
    return HttpResponse.json({ user, assistant, task, deliveryState: "queued" }, { status: 201 });
  }),
  http.get("/api/v1/chat/rooms", ({ request }) => {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? workspaces[0]!.id;
    const lobby: ChatRoom = { id: `lobby-${workspaceId}`, workspaceId, projectId: null, kind: "lobby", title: "工作区大厅", archivedAt: null, createdAt: "2026-07-21T08:00:00.000Z", participantCount: agents.filter((agent) => !agent.deletedAt).length, lastMessageAt: chatMessages.at(-1)?.createdAt ?? null, mode: "conversation", modeState: {}, project: null };
    const projectRooms: ChatRoom[] = projects.filter((project) => !project.deletedAt).map((project) => ({ id: `project-${project.id}`, workspaceId, projectId: project.id, kind: "project", title: project.title, archivedAt: null, createdAt: project.createdAt, participantCount: (chatParticipantIds[`project-${project.id}`] ?? []).length, lastMessageAt: null, mode: "conversation" as const, modeState: {}, project: { id: project.id, title: project.title, sourcePath: project.sourcePath, baseBranch: project.baseBranch } }));
    return HttpResponse.json([lobby, ...projectRooms]);
  }),
  http.get("/api/v1/chat/rooms/:id/messages", ({ params }) => HttpResponse.json(chatMessages.filter((message) => message.roomId === params.id || (message.roomId === "lobby-room" && String(params.id).startsWith("lobby-"))))),
  http.get("/api/v1/chat/rooms/:id/participants", ({ params }) => {
    const roomId = String(params.id);
    const ids = roomId.startsWith("lobby-") ? agents.filter((agent) => !agent.deletedAt).map((agent) => agent.id) : chatParticipantIds[roomId] ?? [];
    return HttpResponse.json(agents.filter((agent) => ids.includes(agent.id) && !agent.deletedAt).map((agent) => ({ roomId, agentId: agent.id, joinedAt: agent.createdAt, removedAt: null, agent })));
  }),
  http.get("/api/v1/chat/rooms/:id/route-preview", () => {
    const agent = agents.find((item) => !item.deletedAt && item.status !== "offline");
    return HttpResponse.json({ mode: "auto", agents: agent ? [{ id: agent.id, name: agent.name, provider: agent.provider, status: agent.status }] : [], reason: agent ? "availability" : "unavailable" });
  }),
  http.post("/api/v1/chat/rooms/:id/messages", async ({ params, request }) => {
    const body = await request.json() as { content: string; mentionAgentIds?: string[]; routing?: { mode: "auto" | "agents"; agentIds?: string[] }; replyToId?: string | null; context?: { projectId?: string | null; issueId?: string | null; taskId?: string | null } };
    const roomId = String(params.id);
    const id = uid("chat-user");
    const explicit = body.routing?.mode === "agents" ? body.routing.agentIds ?? [] : body.mentionAgentIds ?? [];
    const routed = explicit.length ? explicit : agents.filter((agent) => !agent.deletedAt && agent.status !== "offline").slice(0, 1).map((agent) => agent.id);
    if (roomId.startsWith("project-")) chatParticipantIds[roomId] = [...new Set([...(chatParticipantIds[roomId] ?? []), ...routed])];
    const targets: ChatMentionDelivery[] = routed.map((agentId, position) => ({ id: uid("mention"), messageId: id, agentId, position, status: "completed", responseMessageId: null, error: null, hopCount: 0, createdAt: "2026-07-21T09:00:00.000Z", updatedAt: "2026-07-21T09:00:01.000Z", agent: { id: agentId, name: agents.find((agent) => agent.id === agentId)?.name ?? "Agent", provider: agents.find((agent) => agent.id === agentId)?.provider ?? "codex", status: agents.find((agent) => agent.id === agentId)?.status ?? "idle" } }));
    const user: ChatMessage = { id, roomId, sequence: chatMessages.length + 1, authorType: "user", authorAgentId: null, authorName: "你", content: body.content, status: targets.length ? "completed" : "awaiting_selection", replyToId: body.replyToId ?? null, rootMessageId: id, issueId: body.context?.issueId ?? null, taskId: body.context?.taskId ?? null, context: { projectId: body.context?.projectId ?? (roomId.startsWith("project-") ? roomId.slice(8) : null), issueId: body.context?.issueId ?? null, taskId: body.context?.taskId ?? null }, metadata: {}, createdAt: "2026-07-21T09:00:00.000Z", updatedAt: "2026-07-21T09:00:00.000Z", mentions: targets, tools: [] };
    chatMessages.push(user);
    if (targets[0]) {
      const agent = agents.find((item) => item.id === targets[0]!.agentId)!;
      const response: ChatMessage = { ...user, id: uid("chat-agent"), sequence: user.sequence + 1, authorType: "agent", authorAgentId: agent.id, authorName: agent.name, content: "已通过聊天室工具处理。", rootMessageId: user.id, replyToId: user.id, mentions: [], createdAt: "2026-07-21T09:00:01.000Z", updatedAt: "2026-07-21T09:00:01.000Z" };
      targets[0]!.responseMessageId = response.id;
      chatMessages.push(response);
    }
    return HttpResponse.json({ message: user, candidateAgents: null, route: { mode: explicit.length ? "agents" : "auto", agents: targets.map((target) => target.agent), reason: explicit.length ? "explicit" : targets.length ? "availability" : "unavailable" } }, { status: 201 });
  }),
  http.post("/api/v1/chat/tools/:id/:action", ({ params }) => HttpResponse.json({ id: params.id, messageId: "message", name: "accept_issue", arguments: {}, result: params.action === "cancel" ? { cancelled: true } : {}, status: params.action === "cancel" ? "cancelled" : "completed", createdAt: "2026-07-21T09:00:00.000Z", completedAt: "2026-07-21T09:00:01.000Z" })),
  http.post("/api/v1/chat/rooms/:id/participants", async ({ params, request }) => {
    const body = await request.json() as { agentId: string }; const agent = agents.find((item) => item.id === body.agentId); if (!agent) return notFound("Agent");
    const roomId = String(params.id); chatParticipantIds[roomId] = [...new Set([...(chatParticipantIds[roomId] ?? []), agent.id])];
    return HttpResponse.json({ roomId, agentId: agent.id, joinedAt: agent.createdAt, removedAt: null, agent }, { status: 201 });
  }),
  http.delete("/api/v1/chat/rooms/:id/participants/:agentId", () => new HttpResponse(null, { status: 204 })),

  http.get("/api/v1/issues", ({ request }) => {
    const url = new URL(request.url);
    const deleted = url.searchParams.get("deleted") === "true";
    const search = url.searchParams.get("search")?.toLowerCase() ?? "";
    const projectId = url.searchParams.get("projectId");
    const assigneeId = url.searchParams.get("assigneeId");
    let result = issues.filter((i) => deleted ? Boolean(i.deletedAt) : !i.deletedAt);
    if (search) result = result.filter((i) => i.title.toLowerCase().includes(search) || (i.description ?? "").toLowerCase().includes(search));
    if (projectId) result = result.filter((i) => i.projectId === projectId);
    if (assigneeId) result = result.filter((i) => i.assigneeId === assigneeId);
    return HttpResponse.json(result);
  }),

  http.get("/api/v1/issues/:id", ({ params }) => {
    const id = params.id as string;
    if (issueDetails[id]) return HttpResponse.json(issueDetails[id]);
    const issue = issues.find((i) => i.id === id);
    if (!issue) return notFound("Issue");
    return HttpResponse.json(makeIssueDetail({ issue, comments: comments[id] ?? [], tasks: tasks.filter((t) => t.issueId === id), activity: activities.filter((a) => a.issueId === id) }));
  }),

  http.get("/api/v1/issues/:id/acceptance", ({ params }) => {
    const id = params.id as string;
    if (acceptanceDetails[id]) return HttpResponse.json(acceptanceDetails[id]);
    const issue = issues.find((i) => i.id === id);
    if (!issue) return notFound("Issue");
    return HttpResponse.json(makeAcceptanceDetail(issue));
  }),

  http.post("/api/v1/issues", async ({ request }) => {
    const body = await request.json() as Partial<Issue> & { workspaceId: string };
    if (!body.title) return validationError("标题不能为空");
    const issue = makeIssue({ ...body, workspaceId: body.workspaceId, id: uid("issue") });
    issues.push(issue);
    return HttpResponse.json(issue, { status: 201 });
  }),

  http.patch("/api/v1/issues/:id", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as Partial<Issue>;
    const index = issues.findIndex((i) => i.id === id);
    if (index === -1) return notFound("Issue");
    if (issues[index]!.deletedAt && Object.keys(body).length > 0) return conflict("已删除 Issue 不能修改");
    Object.assign(issues[index]!, body, { updatedAt: "2026-07-21T09:00:00.000Z" });
    return HttpResponse.json(issues[index]);
  }),

  http.post("/api/v1/issues/reorder", async ({ request }) => {
    const body = await request.json() as { updates: { id: string; status: Issue["status"]; position: number }[] };
    for (const update of body.updates) {
      const issue = issues.find((i) => i.id === update.id);
      if (issue) { issue.status = update.status; issue.position = update.position; }
    }
    return HttpResponse.json(issues);
  }),

  http.post("/api/v1/issues/:id/comments", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as { content: string };
    if (!body.content?.trim()) return validationError("评论内容不能为空");
    const comment = makeComment({ issueId: id, content: body.content });
    if (!comments[id]) comments[id] = [];
    comments[id]!.push(comment);
    return HttpResponse.json(comment, { status: 201 });
  }),

  http.post("/api/v1/issues/:id/accept", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as { note?: string; criteria?: string[]; results?: unknown[] };
    const issue = issues.find((i) => i.id === id);
    if (!issue) return notFound("Issue");
    if (issue.status !== "in_review") return conflict("Issue 不在验收状态");
    const review = makeIssueReview({ issueId: id, decision: "accepted", criteria: body.criteria ?? [], note: body.note ?? null });
    issue.status = "done";
    return HttpResponse.json({ issue, comment: makeComment({ issueId: id, type: "status_change", content: "验收通过" }), task: null, review });
  }),

  http.post("/api/v1/issues/:id/reject", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as { feedback: string; failedCriteria?: { criterion: unknown; note: string }[] };
    const issue = issues.find((i) => i.id === id);
    if (!issue) return notFound("Issue");
    if (!body.feedback?.trim()) return validationError("反馈不能为空");
    const review = makeIssueReview({ issueId: id, decision: "rejected", note: body.feedback });
    issue.status = "in_progress";
    const retryTask = makeTask({ issueId: id, status: "queued" });
    tasks.push(retryTask);
    return HttpResponse.json({ issue, comment: makeComment({ issueId: id, type: "status_change", content: "验收驳回" }), task: retryTask, review }, { status: 201 });
  }),

  http.delete("/api/v1/issues/:id", ({ params }) => {
    const issue = issues.find((i) => i.id === params.id);
    if (!issue) return notFound("Issue");
    issue.deletedAt = "2026-07-21T09:00:00.000Z";
    return HttpResponse.json(issue);
  }),
  http.post("/api/v1/issues/:id/restore", ({ params }) => {
    const issue = issues.find((i) => i.id === params.id);
    if (!issue) return notFound("Issue");
    issue.deletedAt = null;
    return HttpResponse.json(issue);
  }),
  http.delete("/api/v1/issues/:id/permanent", ({ params }) => {
    const index = issues.findIndex((i) => i.id === params.id);
    if (index === -1) return notFound("Issue");
    issues.splice(index, 1);
    return HttpResponse.json({ id: params.id as string, permanentlyDeleted: true, removedWorktreeCount: 0 } satisfies PermanentDeleteResult);
  }),

  http.get("/api/v1/projects", ({ request }) => {
    const url = new URL(request.url);
    const deleted = url.searchParams.get("deleted") === "true";
    return HttpResponse.json(projects.filter((p) => deleted ? Boolean(p.deletedAt) : !p.deletedAt));
  }),

  http.get("/api/v1/projects/:id", ({ params }) => {
    const id = params.id as string;
    if (projectDetails[id]) return HttpResponse.json(projectDetails[id]);
    const project = projects.find((p) => p.id === id);
    if (!project) return notFound("项目");
    return HttpResponse.json(makeProjectDetail({ project, issues: issues.filter((i) => i.projectId === id) }));
  }),

  http.get("/api/v1/projects/:id/git", ({ params }) => {
    const id = params.id as string;
    if (projectGitDetails[id]) return HttpResponse.json(projectGitDetails[id]);
    const project = projects.find((p) => p.id === id);
    if (!project) return notFound("项目");
    return HttpResponse.json(makeProjectGitDetail({ sourcePath: project.sourcePath }));
  }),

  http.post("/api/v1/projects/preflight", async ({ request }) => {
    const body = await request.json() as { sourcePath: string };
    return HttpResponse.json({ sourcePath: body.sourcePath, suggestedTitle: "项目", isGit: true, initializationRequired: false, repositoryRoot: body.sourcePath, branch: "main", head: "abc12345", clean: true, detached: false });
  }),

  http.post("/api/v1/projects", async ({ request }) => {
    const body = await request.json() as Partial<Project> & { workspaceId: string; mode?: string };
    if (body.mode !== "load" && !body.title) return validationError("项目名称不能为空");
    const project = makeProject({ id: uid("project"), workspaceId: body.workspaceId, title: body.title ?? "加载的项目", description: body.description ?? null, sourcePath: body.sourcePath ?? null, repositoryMode: body.mode === "load" ? "loaded" : "managed" });
    projects.push(project);
    return HttpResponse.json(project, { status: 201 });
  }),

  http.patch("/api/v1/projects/:id", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as Partial<Project>;
    const project = projects.find((p) => p.id === id);
    if (!project) return notFound("项目");
    Object.assign(project, body);
    return HttpResponse.json(project);
  }),

  http.delete("/api/v1/projects/:id", ({ params }) => {
    const project = projects.find((p) => p.id === params.id);
    if (!project) return notFound("项目");
    const activeTask = tasks.find((t) => issues.find((i) => i.id === t.issueId)?.projectId === project.id && !t.deletedAt && ["queued", "dispatched", "running"].includes(t.status));
    if (activeTask) return conflict("存在活跃 Task，无法删除");
    project.deletedAt = "2026-07-21T09:00:00.000Z";
    return HttpResponse.json(project);
  }),
  http.post("/api/v1/projects/:id/restore", ({ params }) => {
    const project = projects.find((p) => p.id === params.id);
    if (!project) return notFound("项目");
    project.deletedAt = null;
    return HttpResponse.json(project);
  }),
  http.delete("/api/v1/projects/:id/permanent", ({ params }) => {
    const index = projects.findIndex((p) => p.id === params.id);
    if (index === -1) return notFound("项目");
    projects.splice(index, 1);
    return HttpResponse.json({ id: params.id as string, permanentlyDeleted: true, removedWorktreeCount: 0 } satisfies PermanentDeleteResult);
  }),

  http.get("/api/v1/agents", ({ request }) => {
    const url = new URL(request.url);
    const deleted = url.searchParams.get("deleted") === "true";
    return HttpResponse.json(agents.filter((a) => deleted ? Boolean(a.deletedAt) : !a.deletedAt));
  }),

  http.get("/api/v1/agents/:id", ({ params }) => {
    const agent = agents.find((a) => a.id === params.id);
    if (!agent) return notFound("Agent");
    return HttpResponse.json(agent);
  }),

  http.get("/api/v1/agents/:id/sessions", ({ params, request }) => {
    const id = params.id as string;
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (agentSessions[id]) {
      const page = agentSessions[id]!;
      return HttpResponse.json({ ...page, items: page.items.slice(offset, offset + limit), limit, offset });
    }
    return HttpResponse.json(makeAgentSessionsPage());
  }),

  http.get("/api/v1/agents/:id/sessions/:sessionKey", ({ params }) => {
    const key = params.id + ":" + params.sessionKey;
    if (sessionDetails[key]) return HttpResponse.json(sessionDetails[key]);
    const summary = Object.values(agentSessions).flatMap((p) => p.items).find((s) => s.sessionKey === params.sessionKey);
    return HttpResponse.json(makeAgentSessionDetail({ sessionKey: String(params.sessionKey), kind: (summary?.kind ?? "task") as AgentSessionKind }));
  }),

  http.get("/api/v1/agents/:id/sessions/:sessionKey/events", ({ params, request }) => {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const eventType = url.searchParams.get("eventType");
    const allEvents = taskEvents[String(params.sessionKey)] ?? [];
    const filtered = eventType ? allEvents.filter((e: TaskEvent) => e.eventType === eventType) : allEvents;
    return HttpResponse.json({ items: filtered.slice(offset, offset + limit), eventTypes: [...new Set(allEvents.map((e: TaskEvent) => e.eventType))], total: filtered.length, limit, offset, hasMore: offset + limit < filtered.length } satisfies AgentSessionEventsPage);
  }),

  http.get("/api/v1/providers/:provider/models", ({ params }) => {
    return HttpResponse.json(providerModels[params.provider as string] ?? []);
  }),

  http.post("/api/v1/agents", async ({ request }) => {
    const body = await request.json() as Partial<Agent> & { workspaceId: string };
    if (!body.name) return validationError("名称不能为空");
    const agent = makeAgent({ ...body, workspaceId: body.workspaceId, id: uid("agent") });
    agents.push(agent);
    return HttpResponse.json(agent, { status: 201 });
  }),

  http.patch("/api/v1/agents/:id", async ({ params, request }) => {
    const id = params.id as string;
    const body = await request.json() as Partial<Agent>;
    const agent = agents.find((a) => a.id === id);
    if (!agent) return notFound("Agent");
    if (agent.deletedAt) return conflict("已删除 Agent 不能修改");
    Object.assign(agent, body);
    return HttpResponse.json(agent);
  }),

  http.post("/api/v1/agents/:id/test", async ({ params }) => {
    const agent = agents.find((a) => a.id === params.id);
    if (!agent) return notFound("Agent");
    if (agent.deletedAt) return conflict("已删除 Agent 不能测试");
    await delay(10);
    return HttpResponse.json(makeAgentTestResult());
  }),

  http.delete("/api/v1/agents/:id", ({ params }) => {
    const agent = agents.find((a) => a.id === params.id);
    if (!agent) return notFound("Agent");
    const activeTask = tasks.find((t) => t.agentId === agent.id && !t.deletedAt && ["queued", "dispatched", "running"].includes(t.status));
    if (activeTask) return conflict("存在活跃 Task，无法删除");
    agent.deletedAt = "2026-07-21T09:00:00.000Z";
    return HttpResponse.json(agent);
  }),
  http.post("/api/v1/agents/:id/restore", ({ params }) => {
    const agent = agents.find((a) => a.id === params.id);
    if (!agent) return notFound("Agent");
    agent.deletedAt = null;
    agent.status = "idle";
    return HttpResponse.json(agent);
  }),
  http.delete("/api/v1/agents/:id/permanent", ({ params }) => {
    const index = agents.findIndex((a) => a.id === params.id);
    if (index === -1) return notFound("Agent");
    agents.splice(index, 1);
    return HttpResponse.json({ id: params.id as string, permanentlyDeleted: true, removedWorkDirCount: 0 } satisfies AgentPermanentDeleteResult);
  }),

  http.get("/api/v1/tasks", ({ request }) => {
    const url = new URL(request.url);
    const deleted = url.searchParams.get("deleted") === "true";
    const status = url.searchParams.get("status");
    const issueId = url.searchParams.get("issueId");
    let result = tasks.filter((t) => deleted ? Boolean(t.deletedAt) : !t.deletedAt);
    if (status) result = result.filter((t) => t.status === status);
    if (issueId) result = result.filter((t) => t.issueId === issueId);
    return HttpResponse.json(result);
  }),

  http.get("/api/v1/runs", ({ request }) => {
    const url = new URL(request.url);
    const scope = url.searchParams.get("scope");
    if (scope === "active") return HttpResponse.json(tasks.filter((task) => !task.deletedAt && ["queued", "dispatched", "running"].includes(task.status)).map(runSummary));
    const latest = new Map<string, Task>();
    for (const task of tasks.filter((item) => !item.deletedAt)) if (!latest.has(task.issueId)) latest.set(task.issueId, task);
    return HttpResponse.json([...latest.values()].filter((task) => task.status === "failed").map(runSummary));
  }),

  http.get("/api/v1/runs/:id", ({ params }) => {
    const task = tasks.find((item) => item.id === params.id);
    if (!task) return notFound("Task");
    const events = taskEvents[task.id] ?? [];
    const messages = events.filter((event) => event.eventType === "message_chunk").map((event) => (event.payload as { text?: string }).text).filter(Boolean);
    const delivery = events.filter((event) => event.eventType === "delivery_evidence").at(-1);
    const detail: ExecutionRunDetail = { ...runSummary(task), resultSummary: messages.at(-1) ?? null, tools: [], delivery: delivery ? delivery.payload as ExecutionRunDetail["delivery"] : null, gitCommits: [], eventCount: events.length };
    return HttpResponse.json(detail);
  }),

  http.get("/api/v1/runs/:id/events", ({ params, request }) => {
    const url = new URL(request.url); const limit = Number(url.searchParams.get("limit") ?? 50); const offset = Number(url.searchParams.get("offset") ?? 0); const eventType = url.searchParams.get("eventType");
    const all = taskEvents[params.id as string] ?? []; const filtered = eventType ? all.filter((event) => event.eventType === eventType) : all;
    return HttpResponse.json({ items: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset, hasMore: offset + limit < filtered.length, eventTypes: [...new Set(all.map((event) => event.eventType))] });
  }),

  http.get("/api/v1/tasks/:id", ({ params }) => {
    const task = tasks.find((t) => t.id === params.id);
    if (!task) return notFound("Task");
    return HttpResponse.json({ ...task, events: taskEvents[task.id] ?? [], gitCommits: [] });
  }),

  http.post("/api/v1/tasks/:id/cancel", ({ params }) => {
    const task = tasks.find((t) => t.id === params.id);
    if (!task) return notFound("Task");
    task.status = "cancelled";
    return HttpResponse.json(task);
  }),

  http.post("/api/v1/tasks/:id/retry", ({ params }) => {
    const task = tasks.find((t) => t.id === params.id);
    if (!task) return notFound("Task");
    const newTask = makeTask({ issueId: task.issueId, agentId: task.agentId, status: "queued" });
    tasks.push(newTask);
    return HttpResponse.json(newTask, { status: 201 });
  }),

  http.delete("/api/v1/tasks/:id", ({ params }) => {
    const task = tasks.find((t) => t.id === params.id);
    if (!task) return notFound("Task");
    task.deletedAt = "2026-07-21T09:00:00.000Z";
    return HttpResponse.json(task);
  }),
  http.post("/api/v1/tasks/:id/restore", ({ params }) => {
    const task = tasks.find((t) => t.id === params.id);
    if (!task) return notFound("Task");
    task.deletedAt = null;
    return HttpResponse.json(task);
  }),
  http.delete("/api/v1/tasks/:id/permanent", ({ params }) => {
    const index = tasks.findIndex((t) => t.id === params.id);
    if (index === -1) return notFound("Task");
    tasks.splice(index, 1);
    return HttpResponse.json({ id: params.id as string, permanentlyDeleted: true, removedWorktreeCount: 0 } satisfies PermanentDeleteResult);
  }),
];

export const server = setupServer(...handlers);
