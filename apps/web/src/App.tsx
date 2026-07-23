import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { DndContext, useDraggable, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import {
  Activity, AlertTriangle, ArrowLeft, AtSign, BarChart3, Bot, Boxes, BrainCircuit, Bug, ChevronDown, ChevronRight, CircleCheck, CircleDot, Clock3, Command, Copy, CornerUpLeft,
  Eye, FileDiff, FileJson, FolderKanban, Gauge, GitBranch, Inbox, LayoutDashboard, List, Menu, MessageSquare, Moon,
  Hash, PanelLeftClose, Pencil, PlayCircle, Plus, RefreshCw, RotateCcw, Search, Send, SquareKanban, Sun, TerminalSquare, Trash2, Users, Wrench, X, Zap,
} from "lucide-react";
import type { AcceptanceCriterion, AcceptanceCriterionResult, AcceptanceEvidence, Agent, AgentPermanentDeleteResult, AgentSessionDetail, AgentSessionEventsPage, AgentSessionsPage, AgentTestResult, AgentTranscriptItem, ChatMessage, ChatParticipant, ChatRoom, ChatRoutePreview, ChatToolCall, ChatTurn, DeliveryEvidence, ExecutionRunDetail, ExecutionRunEventsPage, ExecutionRunSummary, GitPreflight, Issue, IssueAcceptanceDetail, IssueDetail, IssuePriority, IssueReview, IssueReviewResult, IssueStatus, PermanentDeleteResult, Project, ProjectActiveWork, ProjectDetail, ProjectGitDetail, ProviderModelOption, Task, TaskEvent, Workspace } from "@agentforge/shared";
import { ACCEPTANCE_CRITERION_TYPES, AGENT_STATUSES, ISSUE_PRIORITIES, ISSUE_STATUSES, PROJECT_STATUSES } from "@agentforge/shared";
import { api, queryString } from "./api.js";

const issueLabels: Record<IssueStatus, string> = { backlog: "待整理", todo: "待办", in_progress: "进行中", in_review: "待审核", done: "已完成", blocked: "受阻", cancelled: "已取消" };
const priorityLabels: Record<IssuePriority, string> = { urgent: "紧急", high: "高", medium: "中", low: "低", none: "无" };
const projectLabels = { planned: "计划中", in_progress: "进行中", paused: "已暂停", completed: "已完成", cancelled: "已取消" } as const;
const agentLabels = { offline: "离线", idle: "空闲", working: "执行中", blocked: "受阻", error: "异常" } as const;
const taskLabels = { queued: "排队中", dispatched: "已派发", running: "执行中", completed: "已完成", failed: "失败", cancelled: "已取消" } as const;
const boardStatuses: IssueStatus[] = ["backlog", "todo", "in_progress", "in_review", "done"];
const acceptanceTypeLabels = { functional: "功能", automated: "自动化测试", browser: "浏览器", manual: "人工检查" } as const;

type AppContext = { workspaceId: string; workspaces: Workspace[]; setWorkspaceId: (id: string) => void; notify: (message: string, kind?: "ok" | "error") => void };
let appContext: AppContext;
function useApp(): AppContext { return appContext; }

export default function App() {
  const client = useQueryClient();
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/workspaces") });
  const [workspaceId, setWorkspaceId] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; kind: "ok" | "error" } | null>(null);
  const [dark, setDark] = useState(() => localStorage.getItem("agentforge-theme") === "dark" || (!localStorage.getItem("agentforge-theme") && matchMedia("(prefers-color-scheme: dark)").matches));
  useEffect(() => { if (!workspaceId && workspaces.data?.[0]) setWorkspaceId(workspaces.data[0].id); }, [workspaceId, workspaces.data]);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; localStorage.setItem("agentforge-theme", dark ? "dark" : "light"); }, [dark]);
  useEffect(() => {
    const openSearch = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", openSearch);
    return () => window.removeEventListener("keydown", openSearch);
  }, []);
  useEffect(() => {
    const stream = new EventSource("/api/v1/events");
    const refresh = () => client.invalidateQueries();
    let taskEventTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshTaskEvents = () => {
      if (taskEventTimer) return;
      taskEventTimer = setTimeout(() => {
        taskEventTimer = null;
        client.invalidateQueries({ queryKey: ["task"] });
        client.invalidateQueries({ queryKey: ["agent-session"] });
      }, 500);
    };
    for (const event of ["issue.created", "issue.updated", "issue.accepted", "issue.rejected", "issue.deleted", "issue.restored", "issue.permanently_deleted", "issues.reordered", "comment.created", "agent.created", "agent.updated", "agent.deleted", "agent.restored", "agent.greeting", "agent.conversation.updated", "project.created", "project.updated", "project.deleted", "project.restored", "project.permanently_deleted", "task.created", "task.updated", "task.deleted", "task.restored", "task.permanently_deleted", "chat.message.created", "chat.message.updated", "chat.mention.updated", "chat.tool.started", "chat.tool.completed", "chat.tool.failed", "chat.tool.cancelled", "chat.participant.updated"]) stream.addEventListener(event, refresh);
    stream.addEventListener("task.event", refreshTaskEvents);
    stream.addEventListener("agent.permanently_deleted", () => client.invalidateQueries({ queryKey: ["agents"] }));
    return () => { stream.close(); if (taskEventTimer) clearTimeout(taskEventTimer); };
  }, [client]);
  const notify = (message: string, kind: "ok" | "error" = "ok") => { setToast({ message, kind }); setTimeout(() => setToast(null), 2800); };
  appContext = { workspaceId, workspaces: workspaces.data ?? [], setWorkspaceId, notify };

  return <div className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Command size={16} /></div><span>AgentForge</span></div>
      <nav className="nav-main">
        <NavItem to="/" icon={<LayoutDashboard />} label="概览" />
        <NavItem to="/issues" icon={<SquareKanban />} label="Issue" />
        <NavItem to="/projects" icon={<FolderKanban />} label="项目" />
        <NavItem to="/agents" icon={<Bot />} label="Agents" />
      </nav>
    </aside>
    <main className="main-area">
      <header className="topbar">
        <button className="icon-button sidebar-toggle" onClick={() => setSidebarOpen((value) => !value)} aria-label="切换侧栏">{sidebarOpen ? <PanelLeftClose size={18} /> : <Menu size={18} />}</button>
        <div className="workspace-picker"><Boxes size={15} /><select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>{(workspaces.data ?? []).map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select><ChevronDown size={13} /></div>
        <div className="topbar-spacer" />
        <button type="button" className="search-shell" onClick={() => setSearchOpen(true)} aria-label="全局搜索"><Search size={15} /><span>搜索…</span><kbd aria-hidden="true">⌘K</kbd></button>
        <div className="topbar-tools">
          <button className="icon-button topbar-theme" onClick={() => setDark((value) => !value)} aria-label="切换主题" title={dark ? "亮色模式" : "暗色模式"}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button>
          <div className="avatar identity-badge" title="AgentForge 本地工作区">AF</div>
        </div>
      </header>
      <div className="page-scroll">
        {!workspaceId ? <PageLoading /> : <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/issues" element={<IssuesPage />} />
          <Route path="/issues/:id" element={<IssueDetailPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/:id" element={<AgentDetailPage />} />
          <Route path="/runs" element={<Navigate to="/" replace />} />
          <Route path="/tasks" element={<Navigate to="/" replace />} />
        </Routes>}
      </div>
    </main>
    <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
    {toast && <div className={`toast ${toast.kind}`}>{toast.kind === "ok" ? <CircleCheck /> : <X />}{toast.message}</div>}
  </div>;
}

function NavItem({ to, icon, label }: { to: string; icon: ReactNode; label: string }) {
  return <NavLink to={to} end={to === "/"} className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>{icon}<span>{label}</span></NavLink>;
}

function GlobalSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { workspaceId } = useApp();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const issues = useQuery({ queryKey: ["global-search-issues", workspaceId], queryFn: () => api<Issue[]>(`/issues?workspaceId=${workspaceId}`), enabled: open && Boolean(workspaceId) });
  const projects = useQuery({ queryKey: ["global-search-projects", workspaceId], queryFn: () => api<Project[]>(`/projects?workspaceId=${workspaceId}`), enabled: open && Boolean(workspaceId) });
  const agents = useQuery({ queryKey: ["global-search-agents", workspaceId], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}`), enabled: open && Boolean(workspaceId) });
  useEffect(() => { if (!open) setQuery(""); }, [open]);
  const normalized = query.trim().toLocaleLowerCase();
  const results = useMemo(() => {
    if (!normalized) return [];
    const matches = (value: string | null | undefined) => value?.toLocaleLowerCase().includes(normalized);
    return [
      ...(issues.data ?? []).filter((item) => matches(item.title) || matches(item.description) || matches(shortId(item.id))).map((item) => ({ id: item.id, kind: "Issue", title: item.title, detail: `${shortId(item.id)} · ${issueLabels[item.status]}`, path: `/issues/${item.id}`, icon: <CircleCheck /> })),
      ...(projects.data ?? []).filter((item) => matches(item.title) || matches(item.description)).map((item) => ({ id: item.id, kind: "项目", title: item.title, detail: item.baseBranch || "需要 Git 设置", path: `/projects/${item.id}`, icon: <FolderKanban /> })),
      ...(agents.data ?? []).filter((item) => matches(item.name) || matches(item.model) || matches(item.instructions)).map((item) => ({ id: item.id, kind: "Agent", title: item.name, detail: `${item.provider} · ${item.model}`, path: `/agents/${item.id}`, icon: <Bot /> })),
    ].slice(0, 12);
  }, [agents.data, issues.data, normalized, projects.data]);
  const select = (path: string) => { onOpenChange(false); navigate(path); };
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay command-overlay" /><Dialog.Content className="command-palette" aria-describedby={undefined}><Dialog.Title className="sr-only">全局搜索</Dialog.Title><label className="command-input"><Search /><input autoFocus aria-label="搜索 Issue、项目或 Agent" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索 Issue、项目或 Agent…" /><kbd aria-hidden="true">ESC</kbd></label><div className="command-results">{!query.trim() ? <div className="command-hint"><Command />输入关键词搜索当前工作区</div> : issues.isLoading || projects.isLoading || agents.isLoading ? <PageLoading /> : results.length ? results.map((item) => <button type="button" key={`${item.kind}-${item.id}`} onClick={() => select(item.path)}><span className="command-result-icon">{item.icon}</span><span><strong>{item.title}</strong><small>{item.kind} · {item.detail}</small></span><ChevronRight /></button>) : <Empty compact text="没有找到匹配内容" />}</div><footer><span>Tab 浏览</span><span>↵ 打开</span><span>ESC 关闭</span></footer></Dialog.Content></Dialog.Portal></Dialog.Root>;
}

function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return <div className="page-header"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div><div className="page-actions">{actions}</div></div>;
}

function DashboardPage() {
  const { workspaceId, notify } = useApp(); const client = useQueryClient(); const [params, setParams] = useSearchParams();
  const [content, setContent] = useState(""); const [routingMode, setRoutingMode] = useState<"auto" | "agents">("auto"); const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null); const [contextIssueId, setContextIssueId] = useState<string | null>(null); const [contextTaskId, setContextTaskId] = useState<string | null>(null);
  const [membersOpen, setMembersOpen] = useState(false); const timelineRef = useRef<HTMLDivElement>(null); const composerRef = useRef<HTMLTextAreaElement>(null);
  const rooms = useQuery({ queryKey: ["chat-rooms", workspaceId], queryFn: () => api<ChatRoom[]>(`/chat/rooms?workspaceId=${workspaceId}`) });
  const requestedRoomId = params.get("roomId");
  const recentRoomId = localStorage.getItem(`agentforge-chat-room-${workspaceId}`);
  const room = rooms.data?.find((item) => item.id === requestedRoomId) ?? rooms.data?.find((item) => item.id === recentRoomId) ?? rooms.data?.[0] ?? null;
  const messages = useQuery({ queryKey: ["chat-messages", room?.id], queryFn: () => api<ChatMessage[]>(`/chat/rooms/${room!.id}/messages?limit=100`), enabled: Boolean(room) });
  const participants = useQuery({ queryKey: ["chat-participants", room?.id], queryFn: () => api<ChatParticipant[]>(`/chat/rooms/${room!.id}/participants`), enabled: Boolean(room) });
  const workspaceAgents = useQuery({ queryKey: ["agents", workspaceId, false], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}&deleted=false`) });
  const issues = useQuery({ queryKey: ["issues", workspaceId, room?.projectId], queryFn: () => api<Issue[]>(`/issues${queryString({ workspaceId, projectId: room?.projectId ?? undefined })}`), enabled: Boolean(room) });
  const activeRuns = useQuery({ queryKey: ["runs", workspaceId, "active"], queryFn: () => api<ExecutionRunSummary[]>(`/runs?workspaceId=${workspaceId}&scope=active`) });
  const attentionRuns = useQuery({ queryKey: ["runs", workspaceId, "attention"], queryFn: () => api<ExecutionRunSummary[]>(`/runs?workspaceId=${workspaceId}&scope=attention`) });
  useEffect(() => {
    if (!room) return;
    localStorage.setItem(`agentforge-chat-room-${workspaceId}`, room.id);
    if (requestedRoomId !== room.id) setParams({ roomId: room.id }, { replace: true });
  }, [requestedRoomId, room, setParams, workspaceId]);
  useEffect(() => {
    if (!room) return;
    setContent(localStorage.getItem(`agentforge-chat-draft-${room.id}`) ?? "");
    setRoutingMode("auto"); setSelectedAgentIds([]); setReplyTo(null); setContextIssueId(null); setContextTaskId(null);
  }, [room?.id]);
  const send = useMutation({
    mutationFn: ({ message, agents }: { message: string; agents: string[] }) => api<ChatTurn>(`/chat/rooms/${room!.id}/messages`, { method: "POST", body: JSON.stringify({
      content: message, routing: { mode: agents.length ? "agents" : "auto", agentIds: agents }, replyToId: replyTo?.id ?? null,
      context: { projectId: room?.projectId ?? null, issueId: contextIssueId, taskId: contextTaskId },
    }) }),
    onMutate: ({ message, agents }) => {
      const previous = client.getQueryData<ChatMessage[]>(["chat-messages", room!.id]);
      const optimistic: ChatMessage = { id: `optimistic-${crypto.randomUUID()}`, roomId: room!.id, sequence: (previous?.at(-1)?.sequence ?? 0) + 1, authorType: "user", authorAgentId: null, authorName: "你", content: message, status: "queued", replyToId: replyTo?.id ?? null, rootMessageId: "", issueId: contextIssueId, taskId: contextTaskId, context: { projectId: room?.projectId ?? null, issueId: contextIssueId, taskId: contextTaskId }, metadata: { routedAgentIds: agents }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), mentions: [], tools: [] };
      client.setQueryData(["chat-messages", room!.id], [...(previous ?? []), optimistic]);
      setContent(""); localStorage.removeItem(`agentforge-chat-draft-${room!.id}`); setSelectedAgentIds([]); setRoutingMode("auto"); setReplyTo(null); setContextIssueId(null); setContextTaskId(null);
      return { previous };
    },
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["chat-messages", room!.id] }); void client.invalidateQueries({ queryKey: ["chat-participants", room!.id] }); void client.invalidateQueries({ queryKey: ["chat-rooms", workspaceId] }); },
    onError: (error: Error, variables, context) => { if (context?.previous) client.setQueryData(["chat-messages", room!.id], context.previous); setContent(variables.message); setSelectedAgentIds(variables.agents); setRoutingMode(variables.agents.length ? "agents" : "auto"); notify(error.message, "error"); },
  });
  useEffect(() => { const timeline = timelineRef.current; if (!timeline) return; if (typeof timeline.scrollTo === "function") timeline.scrollTo({ top: timeline.scrollHeight, behavior: "smooth" }); else timeline.scrollTop = timeline.scrollHeight; }, [messages.data?.length, send.isPending]);
  const availableAgents = (workspaceAgents.data ?? []).filter((agent) => agent.status !== "offline");
  const participantIds = new Set((participants.data ?? []).map((participant) => participant.agentId));
  const visibleMentionIds = mentionIdsInText(content, availableAgents);
  const outgoingAgentIds = [...new Set([...selectedAgentIds, ...visibleMentionIds])].slice(0, 3);
  const deferredContent = useDeferredValue(content);
  const routePreview = useQuery({ queryKey: ["chat-route-preview", room?.id, deferredContent, replyTo?.id, contextIssueId, contextTaskId], queryFn: () => api<ChatRoutePreview>(`/chat/rooms/${room!.id}/route-preview${queryString({ content: deferredContent, replyToId: replyTo?.id, issueId: contextIssueId, taskId: contextTaskId })}`), enabled: Boolean(room) && routingMode === "auto" && availableAgents.length > 0 });
  const submit = () => { const message = content.trim(); if (!message || send.isPending || !room) return; send.mutate({ message, agents: routingMode === "agents" || visibleMentionIds.length ? outgoingAgentIds : [] }); };
  const switchRoom = (id: string) => setParams({ roomId: id });
  const mentionQuery = content.match(/(?:^|\s)@([^\s@]*)$/)?.[1]?.toLowerCase() ?? null;
  const mentionSuggestions = mentionQuery === null ? [] : availableAgents.filter((agent) => agent.name.toLowerCase().includes(mentionQuery)).slice(0, 6);
  const issueQuery = content.match(/(?:^|\s)#([^\s#]*)$/)?.[1]?.toLowerCase() ?? null;
  const issueSuggestions = issueQuery === null ? [] : (issues.data ?? []).filter((issue) => issue.title.toLowerCase().includes(issueQuery)).slice(0, 6);
  const actionQuery = content.match(/(?:^|\s)\/([^\s/]*)$/)?.[1]?.toLowerCase() ?? null;
  const actionSuggestions = actionQuery === null ? [] : CHAT_ACTIONS.filter((action) => action.label.includes(actionQuery) || action.key.includes(actionQuery)).slice(0, 6);
  const chooseMention = (agent: Agent) => { setContent((current) => current.replace(/(^|\s)@([^\s@]*)$/, `$1@${agent.name} `)); setRoutingMode("agents"); composerRef.current?.focus(); };
  const chooseIssue = (issue: Issue) => { setContent((current) => current.replace(/(^|\s)#([^\s#]*)$/, `$1#${issue.title} `)); setContextIssueId(issue.id); composerRef.current?.focus(); };
  const chooseAction = (prompt: string) => { setContent((current) => current.replace(/(^|\s)\/([^\s/]*)$/, `$1${prompt}`)); composerRef.current?.focus(); };
  const selectAgent = (id: string | null) => { setRoutingMode(id ? "agents" : "auto"); setSelectedAgentIds(id ? [id] : []); };
  const beginReply = (message: ChatMessage, agentId?: string | null) => { setReplyTo(message); if (agentId) selectAgent(agentId); composerRef.current?.focus(); };
  const steerRun = (run: ExecutionRunSummary) => { setContextIssueId(run.issue.id); setContextTaskId(run.taskId); selectAgent(run.agent.id); setContent(""); composerRef.current?.focus(); };
  if (rooms.isLoading) return <PageLoading />;
  return <div className="page command-center-page">
    <div className="command-center-layout">
      <section className="main-agent-console">
        <header className="main-agent-header chat-room-header"><div className="chat-room-identity"><RoomSwitcher rooms={rooms.data ?? []} room={room} onChange={switchRoom} /><p>{room?.kind === "project" ? `${room.project?.sourcePath ?? "项目目录未配置"} · ${room.project?.baseBranch ?? "等待 Git 设置"}` : "所有当前 Agent 都在大厅；使用 @ 指定接力顺序"}</p></div><button className="button secondary small" onClick={() => setMembersOpen(true)}><Bot />成员 {participants.data?.length ?? 0}</button></header>
        <div className="main-agent-timeline" ref={timelineRef}>{messages.isLoading ? <PageLoading /> : messages.data?.length ? messages.data.map((message) => <ChatMessageView message={message} key={message.id} onReply={beginReply} />) : <ChatWelcome room={room} onPrompt={setContent} />}</div>
        <div className="main-agent-composer chat-composer">
          {(replyTo || contextIssueId || contextTaskId) && <div className="composer-context">{replyTo && <span><CornerUpLeft />回复 {replyTo.authorName}<button aria-label="取消回复" onClick={() => setReplyTo(null)}><X /></button></span>}{contextIssueId && <span><Hash />{issues.data?.find((issue) => issue.id === contextIssueId)?.title ?? "关联 Issue"}<button aria-label="移除 Issue 上下文" onClick={() => { setContextIssueId(null); setContextTaskId(null); }}><X /></button></span>}{contextTaskId && <span><Activity />指挥当前执行</span>}</div>}
          <div className="chat-compose-shell">
            <ResponderPicker agents={availableAgents} mode={routingMode} selectedIds={outgoingAgentIds} preview={routePreview.data ?? null} onSelect={selectAgent} />
            <div className="chat-input-wrap">
              {mentionSuggestions.length > 0 && <SuggestionList label="Agent 提及建议">{mentionSuggestions.map((agent) => <button type="button" role="option" onClick={() => chooseMention(agent)} key={agent.id}><span className={`agent-state ${agent.status}`} /><strong>{agent.name}</strong><small>{room?.kind === "project" && !participantIds.has(agent.id) ? `加入项目 · ${agent.taskAffinity || agentLabels[agent.status]}` : agent.taskAffinity || agentLabels[agent.status]}</small></button>)}</SuggestionList>}
              {!mentionSuggestions.length && issueSuggestions.length > 0 && <SuggestionList label="Issue 建议">{issueSuggestions.map((issue) => <button type="button" role="option" onClick={() => chooseIssue(issue)} key={issue.id}><Hash /><strong>{issue.title}</strong><small>{issueLabels[issue.status]}</small></button>)}</SuggestionList>}
              {!mentionSuggestions.length && !issueSuggestions.length && actionSuggestions.length > 0 && <SuggestionList label="快捷动作">{actionSuggestions.map((action) => <button type="button" role="option" onClick={() => chooseAction(action.prompt)} key={action.key}><Command /><strong>{action.label}</strong><small>{action.hint}</small></button>)}</SuggestionList>}
              <textarea ref={composerRef} aria-label="发送聊天室消息" disabled={!room || room.archivedAt !== null || send.isPending} value={content} onChange={(event) => { const value = event.target.value; setContent(value); if (routingMode === "agents" && !selectedAgentIds.length && !mentionIdsInText(value, availableAgents).length) setRoutingMode("auto"); if (room) localStorage.setItem(`agentforge-chat-draft-${room.id}`, value); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); } }} placeholder={room?.archivedAt ? "该项目已归档，聊天室为只读" : "直接描述目标；输入 @ 指定 Agent、# 引用 Issue、/ 使用快捷动作"} />
            </div>
          </div>
          <div><span>{outgoingAgentIds.length > 1 ? `将按消息顺序接力 ${outgoingAgentIds.length} 位 Agent` : routingMode === "agents" ? `由 ${availableAgents.find((agent) => agent.id === outgoingAgentIds[0])?.name ?? "指定 Agent"} 响应` : routePreview.data?.agents[0] ? `预计由 ${routePreview.data.agents[0].name} 响应` : "自动选择合适的 Agent"}</span><button className="button primary" disabled={!room || !content.trim() || send.isPending || room.archivedAt !== null || (routingMode === "agents" && !outgoingAgentIds.length)} onClick={submit}><Send />{send.isPending ? "发送中" : "发送"}</button></div>
        </div>
      </section>
      <aside className="workspace-runtime"><header><div><span>全局执行状态</span><h2>当前运行与异常</h2></div><button className="icon-button" aria-label="刷新运行状态" onClick={() => { void activeRuns.refetch(); void attentionRuns.refetch(); }}><RefreshCw /></button></header><div className="runtime-scroll"><RuntimeGroup title="正在运行" description="排队、派发与执行中" tone="active" runs={activeRuns.data ?? []} loading={activeRuns.isLoading} empty="当前没有 Agent 在运行" onSteer={steerRun} /><RuntimeGroup title="需要处理" description="最新失败且尚未解决" tone="failed" runs={attentionRuns.data ?? []} loading={attentionRuns.isLoading} empty="没有需要处理的异常" /></div></aside>
    </div>
    {room && <ChatMembersModal open={membersOpen} onOpenChange={setMembersOpen} room={room} participants={participants.data ?? []} />}
  </div>;
}

const CHAT_ACTIONS = [
  { key: "status", label: "查看状态", hint: "项目、Issue 与运行概况", prompt: "检查当前项目状态和需要关注的问题" },
  { key: "issue", label: "创建 Issue", hint: "整理需求并创建记录", prompt: "请把下面的需求整理成 Issue：" },
  { key: "split", label: "拆分需求", hint: "拆成可独立执行的 Issues", prompt: "请分析并拆分下面的需求：" },
  { key: "assign", label: "指派 Agent", hint: "选择合适 Agent 执行", prompt: "请为当前 Issue 选择并指派合适的 Agent" },
  { key: "delivery", label: "检查交付", hint: "整理结果和关键证据", prompt: "请检查当前 Issue 的交付结果和验收证据" },
  { key: "review", label: "开始验收", hint: "高影响操作会再次确认", prompt: "请根据验收标准检查并准备验收当前 Issue" },
] as const;

function mentionIdsInText(text: string, agents: Agent[]): string[] {
  return agents.flatMap((agent) => {
    const index = text.toLocaleLowerCase().indexOf(`@${agent.name.toLocaleLowerCase()}`);
    return index < 0 ? [] : [{ id: agent.id, index }];
  }).sort((left, right) => left.index - right.index).map((item) => item.id);
}

function SuggestionList({ label, children }: { label: string; children: ReactNode }) {
  return <div className="mention-autocomplete" role="listbox" aria-label={label}>{children}</div>;
}

function ResponderPicker({ agents, mode, selectedIds, preview, onSelect }: { agents: Agent[]; mode: "auto" | "agents"; selectedIds: string[]; preview: ChatRoutePreview | null; onSelect: (id: string | null) => void }) {
  const selected = agents.filter((agent) => selectedIds.includes(agent.id));
  return <DropdownMenu.Root><DropdownMenu.Trigger className="responder-trigger" aria-label="选择响应 Agent"><span className="responder-icon">{selected.length > 1 ? <Users /> : selected.length === 1 ? <Bot /> : <Zap />}</span><span><small>{selected.length > 1 ? "多人接力" : selected.length === 1 ? "指定响应" : "自动响应"}</small><strong>{selected.length ? selected.map((agent) => agent.name).join(" → ") : preview?.agents.length ? "已匹配可用 Agent" : "自动选择"}</strong></span><ChevronDown /></DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="responder-menu" align="start" sideOffset={7}><DropdownMenu.Item onSelect={() => onSelect(null)}><Zap /><span><strong>自动响应</strong><small>根据上下文、专长和负载选择</small></span>{mode === "auto" && <CircleCheck />}</DropdownMenu.Item><DropdownMenu.Separator />{agents.map((agent) => <DropdownMenu.Item onSelect={() => onSelect(agent.id)} key={agent.id}><span className={`agent-state ${agent.status}`} /><span><strong>{agent.name}</strong><small>{agent.taskAffinity || agentLabels[agent.status]}</small></span>{selectedIds.includes(agent.id) && <CircleCheck />}</DropdownMenu.Item>)}</DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>;
}

function RoomSwitcher({ rooms, room, onChange }: { rooms: ChatRoom[]; room: ChatRoom | null; onChange: (id: string) => void }) {
  const lobbyRooms = rooms.filter((item) => item.kind === "lobby");
  const projectRooms = rooms.filter((item) => item.kind === "project");
  const roomItem = (item: ChatRoom) => <DropdownMenu.Item className={`chat-room-option ${room?.id === item.id ? "selected" : ""}`} onSelect={() => onChange(item.id)} key={item.id}>
    <span className={`chat-room-option-icon ${item.kind}`}>{item.kind === "lobby" ? <MessageSquare /> : <FolderKanban />}</span>
    <span className="chat-room-option-copy"><strong>{item.title}</strong><small>{item.kind === "lobby" ? "全部 Agents · 工作区公共对话" : `${item.participantCount} 位成员 · ${item.project?.baseBranch ?? "等待 Git 设置"}`}</small></span>
    {room?.id === item.id && <CircleCheck className="chat-room-option-check" />}
  </DropdownMenu.Item>;
  return <DropdownMenu.Root><DropdownMenu.Trigger className="chat-room-trigger" aria-label="选择聊天室">
    <span className={`chat-room-trigger-icon ${room?.kind ?? "lobby"}`}>{room?.kind === "project" ? <FolderKanban /> : <MessageSquare />}</span>
    <span className="chat-room-trigger-copy"><small>{room?.kind === "project" ? "项目聊天室" : "工作区大厅"}</small><strong>{room?.title ?? "选择聊天室"}</strong></span>
    <ChevronDown />
  </DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="chat-room-menu" align="start" sideOffset={8}>
    <DropdownMenu.Label>工作区</DropdownMenu.Label>
    {lobbyRooms.map(roomItem)}
    {projectRooms.length > 0 && <><DropdownMenu.Separator /><DropdownMenu.Label>项目</DropdownMenu.Label>{projectRooms.map(roomItem)}</>}
  </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>;
}

function ChatWelcome({ room, onPrompt }: { room: ChatRoom | null; onPrompt: (value: string) => void }) { const prompts = ["@一位 Agent 帮我梳理当前项目", "规划需求并拆分为可执行的 Issues", "检查当前运行状态和待验收内容"]; return <div className="main-agent-welcome"><div className="welcome-sigil"><MessageSquare /></div><span>{room?.title ?? "聊天室"}</span><h2>让 Agents 在同一条对话里协作</h2><p>公共消息会持久保存。只有被 @ 或被路由到的 Agent 才会运行，其他成员下次唤醒时自动补齐上下文。</p><div>{prompts.map((prompt) => <button key={prompt} onClick={() => onPrompt(prompt)}>{prompt}<ChevronRight /></button>)}</div></div>; }

function ChatMessageView({ message, onReply }: { message: ChatMessage; onReply: (message: ChatMessage, agentId?: string | null) => void }) {
  const user = message.authorType === "user"; const system = message.authorType === "system"; const handoff = !user && message.mentions.some((mention) => mention.hopCount > 0);
  return <article className={`main-agent-message ${user ? "user" : system ? "system" : "assistant"} ${message.status}`}>
    <div className="message-author">{user ? <span className="avatar">你</span> : system ? <span className="agent-orb mini system"><Command /></span> : <span className="agent-orb mini"><Bot /></span>}<strong>{message.authorName}</strong>{message.issueId && <a className="message-context" href={`/issues/${message.issueId}`}>关联 Issue</a>}{message.taskId && <span className="delivery-state delivered">执行中指令</span>}<time>{relativeTime(message.createdAt)}</time></div>
    {message.replyToId && <div className="message-reply-marker"><CornerUpLeft />延续上一条对话</div>}
    <div className="message-content">{user ? <p>{message.content}</p> : <MarkdownMessage text={message.content} />}</div>
    {message.mentions.length > 0 && <div className={`mention-deliveries ${handoff ? "handoff" : ""}`}>{handoff && <b>Agent 接力</b>}{message.mentions.map((mention) => <span className={mention.status} key={mention.id}>@{mention.agent.name} · {mention.status === "queued" ? "排队" : mention.status === "running" ? "回复中" : mention.status === "completed" ? "已回复" : "失败"}</span>)}</div>}
    {message.tools.length > 0 && <div className="main-agent-tools">{message.tools.map((tool) => <ChatToolCard tool={tool} key={tool.id} />)}</div>}
    {!system && !message.id.startsWith("optimistic-") && <div className="message-actions"><button onClick={() => onReply(message, message.authorAgentId)}><CornerUpLeft />回复</button>{message.authorAgentId && <button onClick={() => onReply(message, message.authorAgentId)}><Bot />继续让 {message.authorName} 处理</button>}</div>}
  </article>;
}

function ChatToolCard({ tool }: { tool: ChatToolCall }) {
  const { notify } = useApp(); const client = useQueryClient(); const navigate = useNavigate();
  const labels: Record<string, string> = { list_projects: "查看项目", list_issues: "查看 Issues", list_agents: "查看 Agents", inspect_issue: "检查 Issue", create_project: "创建项目", load_project: "加载项目", create_issue: "新建 Issue", update_issue: "更新 Issue", assign_issue: "指派 Agent", message_agent: "指挥 Agent", split_issue: "拆分 Issue", accept_issue: "验收 Issue", reject_issue: "驳回 Issue", search_chat_history: "搜索聊天历史", mention_agent: "邀请 Agent 接力" };
  const act = useMutation({ mutationFn: (action: "confirm" | "cancel") => api<ChatToolCall>(`/chat/tools/${tool.id}/${action}`, { method: "POST" }), onSuccess: (_result, action) => { void client.invalidateQueries({ queryKey: ["chat-messages"] }); notify(action === "confirm" ? "操作已确认执行" : "操作已取消"); }, onError: (error: Error) => notify(error.message, "error") });
  const entity = tool.result && typeof tool.result === "object" && !Array.isArray(tool.result) ? tool.result as Record<string, unknown> : null;
  const entityId = typeof entity?.id === "string" ? entity.id : null;
  const statusLabel = tool.status === "awaiting_confirmation" ? "等待确认" : tool.status === "completed" ? "完成" : tool.status === "failed" ? "失败" : tool.status === "cancelled" ? "已取消" : "执行中";
  return <div className={`main-agent-tool ${tool.status}`}><details><summary><span className="tool-state">{tool.status === "completed" ? <CircleCheck /> : tool.status === "failed" ? <AlertTriangle /> : tool.status === "awaiting_confirmation" ? <Clock3 /> : tool.status === "cancelled" ? <X /> : <RefreshCw />}</span><div><strong>{labels[tool.name] ?? tool.name}</strong><small>{toolSummary(tool)}</small></div><b>{statusLabel}</b><ChevronDown /></summary><div><label>参数</label><pre>{formatPayload(tool.arguments)}</pre>{tool.status !== "awaiting_confirmation" && <><label>结果</label><pre>{formatPayload(tool.result)}</pre></>}</div></details>{tool.status === "awaiting_confirmation" && <div className="tool-confirm"><div><AlertTriangle /><span><strong>确认后执行</strong><small>此操作会改变 Issue 的验收状态。</small></span></div><button disabled={act.isPending} onClick={() => act.mutate("cancel")}>取消</button><button className="primary" disabled={act.isPending} onClick={() => act.mutate("confirm")}>确认执行</button></div>}{tool.status === "completed" && entityId && ["create_issue", "update_issue", "assign_issue", "accept_issue", "reject_issue"].includes(tool.name) && <div className="tool-result-actions"><button onClick={() => navigate(`/issues/${entityId}`)}><ChevronRight />打开 Issue</button></div>}</div>;
}

function RuntimeGroup({ title, description, tone, runs, loading, empty, onSteer }: { title: string; description: string; tone: "active" | "failed"; runs: ExecutionRunSummary[]; loading: boolean; empty: string; onSteer?: (run: ExecutionRunSummary) => void }) { return <section className={`runtime-group ${tone}`}><header><span>{tone === "active" ? <PlayCircle /> : <AlertTriangle />}</span><div><h3>{title}</h3><p>{description}</p></div><b>{runs.length}</b></header>{loading ? <PageLoading /> : <RunList runs={runs} compact emptyText={empty} onSteer={onSteer} />}</section>; }

function toolSummary(tool: ChatToolCall): string { const args = tool.arguments; return String(args.title ?? args.issueId ?? args.sourcePath ?? args.projectId ?? args.search ?? "工作区操作"); }

function ChatMembersModal({ open, onOpenChange, room, participants }: { open: boolean; onOpenChange: (open: boolean) => void; room: ChatRoom; participants: ChatParticipant[] }) {
  const { workspaceId, notify } = useApp(); const client = useQueryClient();
  const agents = useQuery({ queryKey: ["agents", workspaceId, false], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}`), enabled: open });
  const participantIds = new Set(participants.map((item) => item.agentId));
  const available = agents.data?.filter((agent) => !participantIds.has(agent.id)) ?? [];
  const add = useMutation({ mutationFn: (agentId: string) => api(`/chat/rooms/${room.id}/participants`, { method: "POST", body: JSON.stringify({ agentId }) }), onSuccess: () => { void client.invalidateQueries({ queryKey: ["chat-participants", room.id] }); void client.invalidateQueries({ queryKey: ["chat-rooms", workspaceId] }); }, onError: (error: Error) => notify(error.message, "error") });
  const remove = useMutation({ mutationFn: (agentId: string) => api(`/chat/rooms/${room.id}/participants/${agentId}`, { method: "DELETE" }), onSuccess: () => { void client.invalidateQueries({ queryKey: ["chat-participants", room.id] }); void client.invalidateQueries({ queryKey: ["chat-rooms", workspaceId] }); }, onError: (error: Error) => notify(error.message, "error") });
  return <Modal open={open} onOpenChange={onOpenChange} title="聊天室成员" description={room.kind === "lobby" ? "工作区大厅自动包含全部当前 Agent。" : "项目采用显式成员制；Issue 指派时也会自动加入。"}><div className="chat-member-list">{participants.map(({ agent }) => <article key={agent.id}><span className={`agent-state ${agent.status}`} /><div><strong>{agent.name}</strong><small>{agent.provider} · {agent.model} · {agentLabels[agent.status]}</small></div>{room.kind === "project" && <button className="button ghost small" disabled={remove.isPending} onClick={() => remove.mutate(agent.id)}>移出</button>}</article>)}</div>{room.kind === "project" && available.length > 0 && <div className="chat-member-add"><span>添加成员</span>{available.map((agent) => <button type="button" disabled={add.isPending} onClick={() => add.mutate(agent.id)} key={agent.id}><Plus />{agent.name}</button>)}</div>}</Modal>;
}

function IssuesPage() {
  const { workspaceId } = useApp();
  const [view, setView] = useState<"board" | "list">("board");
  const [search, setSearch] = useState("");
  const [projectId, setProjectId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams(); const deleted = searchParams.get("deleted") === "true";
  const query = useQuery({ queryKey: ["issues", workspaceId, search, projectId, assigneeId, deleted], queryFn: () => api<Issue[]>(`/issues${queryString({ workspaceId, search, projectId, assigneeId, deleted: String(deleted) })}`) });
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api<Project[]>(`/projects?workspaceId=${workspaceId}`) });
  const agents = useQuery({ queryKey: ["agents", workspaceId], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}`) });
  return <div className="page issues-page">
    <PageHeader eyebrow="工作管理" title="Issues" description="每个项目 Issue 对应一个 Git 分支，Agent 默认在项目根目录执行。" actions={<><div className="segmented"><button className={!deleted ? "active" : ""} onClick={() => setSearchParams({})}>当前</button><button className={deleted ? "active" : ""} onClick={() => setSearchParams({ deleted: "true" })}>已删除</button></div>{!deleted && <><div className="segmented"><button className={view === "board" ? "active" : ""} onClick={() => setView("board")}><SquareKanban />看板</button><button className={view === "list" ? "active" : ""} onClick={() => setView("list")}><List />列表</button></div><button className="button primary" onClick={() => setCreateOpen(true)}><Plus />新建 Issue</button></>}</>} />
    <div className="filterbar"><label className="filter-search"><Search /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索标题或描述…" /></label><select value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">全部项目</option>{projects.data?.map((project) => <option value={project.id} key={project.id}>{project.title}</option>)}</select><select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}><option value="">全部负责人</option>{agents.data?.map((agent) => <option value={agent.id} key={agent.id}>{agent.name}</option>)}</select></div>
    {query.isLoading ? <PageLoading /> : !deleted && view === "board" ? <IssueBoard issues={query.data ?? []} /> : <IssueTable issues={query.data ?? []} />}
    {!deleted && <IssueDialog open={createOpen} onOpenChange={setCreateOpen} projects={projects.data} agents={agents.data} />}
  </div>;
}

function IssueBoard({ issues }: { issues: Issue[] }) {
  const { workspaceId, notify } = useApp();
  const client = useQueryClient();
  const reorder = useMutation({ mutationFn: (updates: { id: string; status: IssueStatus; position: number }[]) => api<Issue[]>("/issues/reorder", { method: "POST", body: JSON.stringify({ workspaceId, updates }) }), onSuccess: () => client.invalidateQueries({ queryKey: ["issues"] }), onError: (error: Error) => notify(error.message, "error") });
  const onDragEnd = (event: DragEndEvent) => {
    const status = event.over?.id as IssueStatus | undefined;
    const issue = issues.find((item) => item.id === event.active.id);
    if (!status || !issue || status === issue.status) return;
    const position = issues.filter((item) => item.status === status).length;
    reorder.mutate([{ id: issue.id, status, position }]);
  };
  return <DndContext onDragEnd={onDragEnd}><div className="board">{boardStatuses.map((status) => <BoardColumn key={status} status={status} issues={issues.filter((issue) => issue.status === status)} />)}</div></DndContext>;
}

function BoardColumn({ status, issues }: { status: IssueStatus; issues: Issue[] }) {
  const { setNodeRef } = useDroppable({ id: status });
  return <section ref={setNodeRef} className="board-column"><header><div><span className={`status-dot ${status}`} />{issueLabels[status]}<b>{issues.length}</b></div></header><div className="board-cards">{issues.map((issue) => <IssueCard key={issue.id} issue={issue} />)}{!issues.length && <div className="drop-placeholder">拖动 Issue 到这里</div>}</div></section>;
}

function IssueCard({ issue }: { issue: Issue }) {
  const navigate = useNavigate();
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: issue.id });
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined;
  const scheduleLabel = issue.dueDate ? `截止 ${new Date(issue.dueDate).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}` : relativeTime(issue.updatedAt);
  return <article ref={setNodeRef} style={style} className={`issue-card priority-${issue.priority} ${isDragging ? "dragging" : ""}`} {...listeners} {...attributes} onDoubleClick={() => navigate(`/issues/${issue.id}`)}>
    <div className="issue-card-top"><div className="issue-card-badges"><Priority priority={issue.priority} /><span className={`execution-badge ${issue.executionMode}`}>{issue.executionMode === "read_only" ? <Eye /> : <GitBranch />}{issue.executionMode === "read_only" ? "只读" : "变更"}</span></div><span className="issue-key">{shortId(issue.id)}</span></div>
    <h3>{issue.title}</h3>
    <p className={!issue.description ? "empty" : ""}>{issue.description || "暂无补充描述"}</p>
    <footer className="issue-card-meta"><div className="issue-card-context"><span title={issue.projectTitle ?? "未归属项目"}><FolderKanban />{issue.projectTitle ?? "未归属项目"}</span><span title={issue.dueDate ? `截止日期：${issue.dueDate}` : `更新于 ${issue.updatedAt}`}><Clock3 />{scheduleLabel}</span></div><div className="issue-card-actions"><span className="avatar tiny" title={issue.assigneeName ? `负责人：${issue.assigneeName}` : "未分配负责人"}>{initials(issue.assigneeName ?? "未")}</span><button type="button" className="issue-open" aria-label={`查看 Issue：${issue.title}`} title="查看详情" onPointerDown={(event) => event.stopPropagation()} onClick={() => navigate(`/issues/${issue.id}`)}><ChevronRight /></button></div></footer>
  </article>;
}

function IssueTable({ issues }: { issues: Issue[] }) {
  const navigate = useNavigate();
  if (!issues.length) return <Empty text="还没有 Issue，创建一个开始工作" />;
  return <div className="data-table issue-table"><div className="table-row table-head"><span>Issue</span><span>状态</span><span>优先级</span><span>项目</span><span>负责人</span><span>更新</span></div>{issues.map((issue) => <button className={`table-row ${issue.deletedAt ? "deleted" : ""}`} key={issue.id} onClick={() => navigate(`/issues/${issue.id}`)}><span className="issue-cell"><CircleCheck size={17} /><span><strong>{issue.title}</strong><small>{shortId(issue.id)}{issue.deletedByType === "project" ? " · 随项目删除" : ""}</small></span></span><span><StatusPill status={issue.deletedAt ? "deleted" : issue.status} label={issue.deletedAt ? "已删除" : issueLabels[issue.status]} /></span><span><Priority priority={issue.priority} /></span><span>{issue.projectTitle ?? "—"}</span><span>{issue.assigneeName ?? "未分配"}</span><span>{relativeTime(issue.deletedAt ?? issue.updatedAt)}</span></button>)}</div>;
}

function IssueDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { workspaceId, notify } = useApp();
  const client = useQueryClient();
  const detail = useQuery({ queryKey: ["issue", id], queryFn: () => api<IssueDetail>(`/issues/${id}`) });
  const agents = useQuery({ queryKey: ["agents", workspaceId], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}`) });
  const projects = useQuery({ queryKey: ["projects", workspaceId], queryFn: () => api<Project[]>(`/projects?workspaceId=${workspaceId}`) });
  const update = useMutation({ mutationFn: (body: Partial<Issue>) => api<Issue>(`/issues/${id}`, { method: "PATCH", body: JSON.stringify(body) }), onSuccess: () => { client.invalidateQueries({ queryKey: ["issue", id] }); client.invalidateQueries({ queryKey: ["issues"] }); notify("Issue 已更新"); }, onError: (error: Error) => notify(error.message, "error") });
  const [comment, setComment] = useState("");
  const addComment = useMutation({ mutationFn: () => api(`/issues/${id}/comments`, { method: "POST", body: JSON.stringify({ content: comment }) }), onSuccess: () => { setComment(""); client.invalidateQueries({ queryKey: ["issue", id] }); notify("评论已添加"); }, onError: (error: Error) => notify(error.message, "error") });
  if (!detail.data) return <PageLoading />;
  const { issue, comments, tasks, activity, reviews } = detail.data;
  return <div className="page issue-detail-page">
    <div className="detail-toolbar"><button className="back-link" onClick={() => navigate(issue.deletedAt ? "/issues?deleted=true" : "/issues")}>← 返回 Issues</button><RecordLifecycleActions resource="issues" record={issue} label={issue.title} onDone={() => navigate(issue.deletedAt ? "/issues?deleted=true" : "/issues")} /></div>
    {issue.deletedAt && <div className="readonly-notice">此 Issue 已删除{issue.deletedByType === "project" ? "，请从所属项目整体恢复" : ""}。对话、Task 和 Git 记录均为只读。</div>}
    <div className="issue-detail-grid"><section className="issue-main">
      <div className="issue-title-row"><span className="issue-key">{shortId(issue.id)}</span><select disabled={Boolean(issue.deletedAt)} className="status-select" value={issue.status} onChange={(event) => update.mutate({ status: event.target.value as IssueStatus })}>{ISSUE_STATUSES.map((status) => <option value={status} key={status}>{issueLabels[status]}</option>)}</select></div>
      {issue.deletedAt ? <h1 className="readonly-title">{issue.title}</h1> : <InlineTitle value={issue.title} onSave={(title) => update.mutate({ title })} />}
      {issue.executionMode === "read_only" ? <section className="issue-git-strip"><Eye /><div><strong>只读查询</strong><span>在项目根目录的基准分支执行，不创建分支、提交或合并</span></div></section> : issue.gitBranch && <section className="issue-git-strip"><GitBranch /><div><strong>{issue.gitBranch}</strong><span>{issue.gitMergedCommit ? `已合并 ${shortHash(issue.gitMergedCommit)}` : issue.gitWorktreePath ? `项目内并发目录：${issue.gitWorktreePath}` : "默认在项目根目录执行"}</span></div></section>}
      <IssueExecutionProgress issue={issue} tasks={tasks} />
      {!issue.deletedAt && <IssueReviewPanel issue={issue} />}
      <div className="description-block"><h3>描述</h3>{issue.deletedAt ? <p>{issue.description || "暂无描述"}</p> : <InlineTextarea value={issue.description ?? ""} placeholder="添加这项工作的背景和范围…" onSave={(description) => update.mutate({ description })} />}</div>
      <div className="description-block acceptance-block"><h3>验收标准 <span>{issue.acceptanceCriteria.length}</span></h3>{issue.deletedAt ? <ul>{issue.acceptanceCriteria.map((item) => <li key={item.text}><b>{acceptanceTypeLabels[item.type]}</b>{item.text}</li>)}</ul> : <AcceptanceCriteriaEditor items={issue.acceptanceCriteria} onSave={(acceptanceCriteria) => update.mutate({ acceptanceCriteria })} />}</div>
      <IssueReviewHistory reviews={reviews} />
      <div className="timeline-section"><h3>活动 <span>{comments.length + activity.length}</span></h3><div className="timeline">{comments.map((item) => <div className="timeline-entry" key={item.id}><div className="avatar small">{initials(item.authorName ?? "AF")}</div><div><p><strong>{item.authorName}</strong><time>{relativeTime(item.createdAt)}</time></p><div className="comment-body">{item.content}</div></div></div>)}{activity.slice(0, 8).map((item) => <div className="timeline-entry system" key={item.id}><div className="timeline-icon"><Activity /></div><div><p><strong>{activityText(item.action)}</strong><time>{relativeTime(item.createdAt)}</time></p></div></div>)}</div></div>
      {!issue.deletedAt && <form className="comment-composer" onSubmit={(event) => { event.preventDefault(); if (comment.trim()) addComment.mutate(); }}><div className="avatar small">AF</div><div><textarea value={comment} onChange={(event) => setComment(event.target.value)} placeholder="留下评论，使用 @agent-name 派发工作…" /><div><span>支持 @mention 触发 Agent</span><button className="button primary small" disabled={!comment.trim() || addComment.isPending}><Send />发送</button></div></div></form>}
    </section><aside className="issue-side">
      <section className="properties-panel"><h3>属性</h3><Property label="负责人"><select disabled={Boolean(issue.deletedAt)} value={issue.assigneeId ?? ""} onChange={(event) => update.mutate({ assigneeId: event.target.value || null })}><option value="">未分配</option>{agents.data?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></Property><Property label="优先级"><select disabled={Boolean(issue.deletedAt)} value={issue.priority} onChange={(event) => update.mutate({ priority: event.target.value as IssuePriority })}>{ISSUE_PRIORITIES.map((priority) => <option key={priority} value={priority}>{priorityLabels[priority]}</option>)}</select></Property><Property label="执行模式"><select disabled={Boolean(issue.deletedAt) || tasks.length > 0} value={issue.executionMode} onChange={(event) => update.mutate({ executionMode: event.target.value as Issue["executionMode"] })}><option value="change">代码变更</option><option value="read_only">只读查询</option></select></Property><Property label="项目"><select disabled={Boolean(issue.deletedAt) || Boolean(issue.gitBranch) || tasks.length > 0} value={issue.projectId ?? ""} onChange={(event) => update.mutate({ projectId: event.target.value || null })}><option value="">无项目</option>{projects.data?.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></Property><Property label="截止日期"><input disabled={Boolean(issue.deletedAt)} type="date" value={issue.dueDate?.slice(0, 10) ?? ""} onChange={(event) => update.mutate({ dueDate: event.target.value || null })} /></Property></section>
      <IssueTaskHistory issueId={issue.id} tasks={tasks} />
    </aside></div>
  </div>;
}

function IssueTaskHistory({ issueId, tasks }: { issueId: string; tasks: Task[] }) {
  const [archived, setArchived] = useState(false);
  const query = useQuery({ queryKey: ["tasks", issueId, "archived"], queryFn: () => api<Task[]>(`/tasks?issueId=${issueId}&deleted=true`), enabled: archived });
  const shown = archived ? query.data ?? [] : tasks;
  return <section className="properties-panel task-side"><header className="task-history-head"><h3>执行记录 <span>{shown.length}</span></h3><div className="segmented mini"><button className={!archived ? "active" : ""} onClick={() => setArchived(false)}>当前</button><button className={archived ? "active" : ""} onClick={() => setArchived(true)}>已归档</button></div></header>{query.isLoading ? <PageLoading /> : shown.length ? shown.map((task) => <TaskMini key={task.id} task={task} />) : <Empty compact text={archived ? "没有已归档的执行" : "分配 Agent 后会自动创建执行"} />}</section>;
}

function InlineTitle({ value, onSave }: { value: string; onSave: (value: string) => void }) { const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]); return <input className="inline-title" value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={() => draft.trim() && draft !== value && onSave(draft.trim())} />; }
function InlineTextarea({ value, placeholder, onSave }: { value: string; placeholder: string; onSave: (value: string) => void }) { const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]); return <textarea className="inline-textarea" value={draft} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={() => draft !== value && onSave(draft)} />; }
function AcceptanceCriteriaEditor({ items, onSave, immediate = false }: { items: AcceptanceCriterion[]; onSave: (items: AcceptanceCriterion[]) => void; immediate?: boolean }) {
  const [draft, setDraft] = useState(items); useEffect(() => setDraft(items), [items]);
  const commit = (next: AcceptanceCriterion[]) => { setDraft(next); if (immediate) onSave(next); };
  const save = () => { const next = draft.map((item) => ({ ...item, text: item.text.trim() })).filter((item) => item.text); if (JSON.stringify(next) !== JSON.stringify(items)) onSave(next); };
  return <div className="acceptance-editor"><div className="acceptance-editor-rows">{draft.map((criterion, index) => <div className="acceptance-editor-row" key={index}><select value={criterion.type} onChange={(event) => { const next = draft.map((item, itemIndex) => itemIndex === index ? { ...item, type: event.target.value as AcceptanceCriterion["type"] } : item); setDraft(next); if (criterion.text.trim()) onSave(next); }}>{ACCEPTANCE_CRITERION_TYPES.map((type) => <option value={type} key={type}>{acceptanceTypeLabels[type]}</option>)}</select><input value={criterion.text} placeholder="填写可验证的完成标准" onChange={(event) => commit(draft.map((item, itemIndex) => itemIndex === index ? { ...item, text: event.target.value } : item))} onBlur={save} /><button type="button" className="icon-button" aria-label="删除标准" onClick={() => { const next = draft.filter((_, itemIndex) => itemIndex !== index); setDraft(next); onSave(next); }}><X /></button></div>)}</div><button type="button" className="button secondary small acceptance-add" onClick={() => commit([...draft, { text: "", type: "functional" }])}><Plus />添加标准</button><small>选择验证类型后，Agent 会收到明确要求，验收时也会推荐对应证据。</small></div>;
}
function IssueExecutionProgress({ issue, tasks }: { issue: Issue; tasks: Task[] }) { const latest = tasks[0]; const active = latest && ["queued", "dispatched", "running"].includes(latest.status); const stage = issue.status === "done" ? 4 : issue.status === "in_review" ? 3 : active && latest.status !== "queued" ? 2 : latest ? 1 : 0; const steps = ["需求", "已派发", "执行中", "待验收", "已交付"]; return <section className={`issue-progress ${issue.status === "blocked" ? "blocked" : ""}`}><div className="issue-progress-head"><div><Activity /><strong>交付进度</strong></div><span>{latest ? `${latest.agentName ?? "Agent"} · ${taskLabels[latest.status]}` : "等待分配 Agent"}</span></div><div className="issue-progress-track">{steps.map((label, index) => <div className={index < stage ? "complete" : index === stage ? "current" : ""} key={label}><i>{index < stage ? <CircleCheck /> : index + 1}</i><span>{label}</span></div>)}</div>{issue.status === "blocked" && <p>最近一次执行失败或受阻，请打开执行记录查看诊断并重试。</p>}</section>; }
function IssueReviewPanel({ issue }: { issue: Issue }) {
  const { notify } = useApp(); const client = useQueryClient(); const [acceptOpen, setAcceptOpen] = useState(false); const [rejectOpen, setRejectOpen] = useState(false); const [feedback, setFeedback] = useState(""); const [note, setNote] = useState(""); const [results, setResults] = useState<Record<string, AcceptanceCriterionResult>>({}); const [failed, setFailed] = useState<Record<string, string>>({});
  const acceptance = useQuery({ queryKey: ["issue-acceptance", issue.id], queryFn: () => api<IssueAcceptanceDetail>(`/issues/${issue.id}/acceptance`), enabled: issue.status === "in_review" });
  useEffect(() => { if (!acceptOpen || !acceptance.data) return; setResults(Object.fromEntries(acceptance.data.criteria.map((criterion) => [criterion.text, { criterion, passed: false, evidenceIds: [], note: "" }]))); }, [acceptOpen, acceptance.data]);
  const refresh = () => client.invalidateQueries();
  const resultList = issue.acceptanceCriteria.map((criterion) => results[criterion.text]).filter((result): result is AcceptanceCriterionResult => Boolean(result));
  const resultReady = (result: AcceptanceCriterionResult): boolean => {
    if (!result.passed || !acceptance.data) return false;
    const selected = result.evidenceIds.map((id) => acceptance.data!.evidence.find((item) => item.id === id)).filter((item): item is AcceptanceEvidence => Boolean(item));
    if (result.criterion.type === "automated") return selected.some((item) => item.kind === "command" && item.status === "passed");
    if (result.criterion.type === "browser") return selected.some((item) => item.kind === "browser" && item.status === "passed");
    if (result.criterion.type === "manual") return Boolean(result.note.trim());
    return selected.some((item) => item.status !== "failed") || Boolean(result.note.trim());
  };
  const ready = resultList.length === issue.acceptanceCriteria.length && resultList.every(resultReady);
  const quickResults = acceptance.data?.criteria.map((criterion): AcceptanceCriterionResult => {
    const evidenceIds = (acceptance.data?.recommendations[criterion.text] ?? []).filter((id) => acceptance.data?.evidence.some((item) => item.id === id && item.status !== "failed"));
    const needsAttestation = criterion.type === "manual" || (criterion.type === "functional" && evidenceIds.length === 0);
    return { criterion, passed: true, evidenceIds, note: needsAttestation ? "验收人已一键确认该标准符合预期。" : "" };
  }) ?? [];
  const quickReady = Boolean(acceptance.data) && quickResults.length === issue.acceptanceCriteria.length && quickResults.every(resultReady);
  const accept = useMutation({ mutationFn: (payload: { results: AcceptanceCriterionResult[]; note: string }) => api<IssueReviewResult>(`/issues/${issue.id}/accept`, { method: "POST", body: JSON.stringify(payload) }), onSuccess: () => { setAcceptOpen(false); setResults({}); setNote(""); refresh(); notify("验收通过，Issue 已正式交付"); }, onError: (error: Error) => notify(error.message, "error") });
  const reject = useMutation({ mutationFn: () => api<IssueReviewResult>(`/issues/${issue.id}/reject`, { method: "POST", body: JSON.stringify({ feedback, failedCriteria: issue.acceptanceCriteria.filter((criterion) => failed[criterion.text]?.trim()).map((criterion) => ({ criterion, note: failed[criterion.text]!.trim() })) }) }), onSuccess: () => { setRejectOpen(false); setFeedback(""); setFailed({}); refresh(); notify("已驳回并创建新的执行 Task"); }, onError: (error: Error) => notify(error.message, "error") });
  if (issue.status === "done") return <section className="review-panel delivered"><CircleCheck /><div><strong>此 Issue 已验收交付</strong><span>验收记录已写入活动时间线，项目完成度已同步。</span></div></section>;
  if (issue.status !== "in_review") return null;
  const confirmedCount = resultList.filter((result) => result.passed).length;
  return <><section className="review-panel"><div className="review-mark"><CircleCheck /></div><div><strong>Agent 已完成，等待你的验收</strong><span>系统只推荐每条标准最关键的一项证据；证据完整时可直接一键交付。</span></div><div className="review-actions"><button className="button secondary" onClick={() => setRejectOpen(true)}>驳回修改</button><button className="button secondary quick-accept" disabled={!quickReady || accept.isPending} title={quickReady ? "自动采用关键证据并完成交付" : acceptance.isLoading ? "正在整理关键证据" : acceptance.data?.blockers.join("；") || "关键证据不足"} onClick={() => accept.mutate({ results: quickResults, note: "已使用关键证据一键确认验收。" })}><Zap />{accept.isPending ? "正在交付…" : "一键确认验收"}</button><button className="button primary" onClick={() => setAcceptOpen(true)}><CircleCheck />详细验收</button></div></section><Modal wide open={acceptOpen} onOpenChange={setAcceptOpen} title="关键证据与交付" description="每条标准只展示最关键的一项证据；需要时可展开查看完整结果。">{acceptance.isLoading ? <PageLoading /> : acceptance.data ? <div className="acceptance-review"><div className={`acceptance-summary ${ready ? "ready" : "blocked"}`}><div><strong>{ready ? "可以交付" : "暂不可交付"}</strong><span>{issue.acceptanceCriteria.length} 项标准 · {confirmedCount} 项确认通过 · {issue.acceptanceCriteria.length - confirmedCount} 项待确认</span></div>{acceptance.data.blockers.length > 0 && <ul>{acceptance.data.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>}</div><div className="acceptance-cards">{acceptance.data.criteria.length ? acceptance.data.criteria.map((criterion) => <AcceptanceCriterionCard key={criterion.text} criterion={criterion} evidence={acceptance.data!.evidence.filter((item) => acceptance.data!.recommendations[criterion.text]?.includes(item.id))} result={results[criterion.text]} onChange={(result) => setResults((current) => ({ ...current, [criterion.text]: result }))} />) : <div className="no-criteria"><CircleCheck />该 Issue 没有预设验收标准，请填写最终验收备注。</div>}</div><label className="acceptance-note"><span>最终验收备注（可选）</span><textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="总结本次验收范围、结果和已知风险…" /></label><div className="modal-actions"><button className="button secondary" onClick={() => setAcceptOpen(false)}>取消</button><button className="button primary" disabled={!ready || accept.isPending} onClick={() => accept.mutate({ results: resultList, note })}><CircleCheck />{accept.isPending ? "正在交付…" : `确认交付 (${confirmedCount}/${issue.acceptanceCriteria.length})`}</button></div></div> : <div className="error-box">验收证据加载失败</div>}</Modal><Modal wide open={rejectOpen} onOpenChange={setRejectOpen} title="驳回并重新执行" description="选择未通过的标准并写明原因，下一次 Agent 会收到这些返工要求。"><form className="acceptance-reject" onSubmit={(event) => { event.preventDefault(); if (feedback.trim()) reject.mutate(); }}><div className="acceptance-failures">{issue.acceptanceCriteria.map((criterion) => <label key={criterion.text} className={failed[criterion.text] !== undefined ? "selected" : ""}><span><input type="checkbox" checked={failed[criterion.text] !== undefined} onChange={(event) => setFailed((current) => { const next = { ...current }; if (event.target.checked) next[criterion.text] = ""; else delete next[criterion.text]; return next; })} /><b>{acceptanceTypeLabels[criterion.type]}</b>{criterion.text}</span>{failed[criterion.text] !== undefined && <textarea value={failed[criterion.text]} required placeholder="说明此标准为何未通过…" onChange={(event) => setFailed((current) => ({ ...current, [criterion.text]: event.target.value }))} />}</label>)}</div><Field label="总体修改要求" wide><textarea autoFocus required value={feedback} onChange={(event) => setFeedback(event.target.value)} placeholder="说明需要如何修改和重新验证…" /></Field><FormActions onCancel={() => setRejectOpen(false)} pending={reject.isPending} /></form></Modal></>;
}
function AcceptanceCriterionCard({ criterion, evidence, result, onChange }: { criterion: AcceptanceCriterion; evidence: AcceptanceEvidence[]; result?: AcceptanceCriterionResult; onChange: (result: AcceptanceCriterionResult) => void }) { const current = result ?? { criterion, passed: false, evidenceIds: [], note: "" }; const toggleEvidence = (id: string, checked: boolean) => onChange({ ...current, evidenceIds: checked ? [...current.evidenceIds, id] : current.evidenceIds.filter((item) => item !== id) }); return <article className={`acceptance-card ${current.passed ? "passed" : ""}`}><header><span className={`acceptance-type ${criterion.type}`}>{acceptanceTypeLabels[criterion.type]}</span><strong>{criterion.text}</strong><label className="acceptance-pass"><input type="checkbox" checked={current.passed} onChange={(event) => onChange({ ...current, passed: event.target.checked })} /><CircleCheck />通过</label></header><div className="acceptance-evidence-list">{evidence.length ? evidence.map((item) => <label key={item.id} className={current.evidenceIds.includes(item.id) ? "selected" : ""}><input type="checkbox" checked={current.evidenceIds.includes(item.id)} onChange={(event) => toggleEvidence(item.id, event.target.checked)} /><EvidenceIcon kind={item.kind} /><span><strong>{item.title}</strong><small>{item.summary}</small></span><b className={item.source}>{item.source === "agent_reported" ? "Agent 自述" : item.status === "failed" ? "执行失败" : "系统采集"}</b><details><summary>详情</summary><pre>{formatPayload(item.detail)}</pre></details></label>) : <div className="acceptance-missing"><AlertTriangle />{criterion.type === "manual" ? "人工检查需要填写验证过程" : criterion.type === "browser" ? "缺少浏览器证据" : criterion.type === "automated" ? "缺少命令或测试证据" : "没有自动推荐证据，可填写人工验证过程"}</div>}</div><label className="criterion-note"><span>{criterion.type === "manual" ? "人工验证过程（必填）" : "验收说明"}</span><textarea value={current.note} onChange={(event) => onChange({ ...current, note: event.target.value })} placeholder="记录实际操作、观察结果或补充依据…" /></label></article>; }
function EvidenceIcon({ kind }: { kind: AcceptanceEvidence["kind"] }) { return kind === "command" ? <TerminalSquare /> : kind === "browser" ? <LayoutDashboard /> : kind === "git" ? <GitBranch /> : <MessageSquare />; }
function IssueReviewHistory({ reviews }: { reviews: IssueReview[] }) { if (!reviews.length) return null; return <section className="review-history"><header><div><h3>验收记录</h3><span>{reviews.length} 次决策</span></div></header><div>{reviews.map((review) => <article className={review.decision} key={review.id}><div className="review-decision-icon">{review.decision === "accepted" ? <CircleCheck /> : <RotateCcw />}</div><div><header><strong>{review.decision === "accepted" ? "验收通过" : "验收驳回"}</strong><time>{relativeTime(review.createdAt)}</time>{review.taskId && <small>{shortId(review.taskId)}</small>}</header>{review.note && <p>{review.note}</p>}{review.evidence?.results.length ? <div className="review-results">{review.evidence.results.map((result) => <details key={result.criterion.text}><summary><CircleCheck /><b>{acceptanceTypeLabels[result.criterion.type]}</b><span>{result.criterion.text}</span><small>{result.evidenceIds.length} 项证据</small></summary>{result.note && <p>{result.note}</p>}{result.evidenceIds.map((id) => { const evidence = review.evidence?.evidence.find((item) => item.id === id); return evidence ? <div className="review-evidence" key={id}><EvidenceIcon kind={evidence.kind} /><span><strong>{evidence.title}</strong><small>{evidence.summary}</small></span></div> : null; })}</details>)}</div> : review.decision === "accepted" && review.criteria.length > 0 ? <ul>{review.criteria.map((criterion) => <li key={criterion}><CircleCheck />{criterion}</li>)}</ul> : null}{review.retryTaskId && <span>已创建返工 Task {shortId(review.retryTaskId)}</span>}</div></article>)}</div></section>; }
function Property({ label, children }: { label: string; children: ReactNode }) { return <label className="property"><span>{label}</span>{children}</label>; }

function ProjectsPage() {
  const { workspaceId } = useApp(); const navigate = useNavigate(); const [dialogMode, setDialogMode] = useState<"create" | "load" | null>(null); const [searchParams, setSearchParams] = useSearchParams(); const deleted = searchParams.get("deleted") === "true";
  const projects = useQuery({ queryKey: ["projects", workspaceId, deleted], queryFn: () => api<Project[]>(`/projects?workspaceId=${workspaceId}&deleted=${deleted}`) });
  return <div className="page"><PageHeader eyebrow="项目组合" title="项目" description="所有 Git 操作都在项目目录内完成；并发 Agent 才创建项目内临时 worktree。" actions={<><div className="segmented"><button className={!deleted ? "active" : ""} onClick={() => setSearchParams({})}>当前</button><button className={deleted ? "active" : ""} onClick={() => setSearchParams({ deleted: "true" })}>已删除</button></div>{!deleted && <><button className="button secondary" onClick={() => setDialogMode("load")}><GitBranch />加载目录</button><button className="button primary" onClick={() => setDialogMode("create")}><Plus />新建仓库</button></>}</>} />
    <div className="project-grid">{projects.data?.map((project) => { const progress = project.issueCount ? Math.round((project.completedCount ?? 0) / project.issueCount * 100) : 0; return <button className={`project-card ${project.deletedAt ? "deleted" : ""}`} key={project.id} onClick={() => navigate(`/projects/${project.id}`)}><div className="project-card-top"><div className="project-icon"><FolderKanban /></div><StatusPill status={project.deletedAt ? "deleted" : project.status} label={project.deletedAt ? "已删除" : projectLabels[project.status]} /></div><h3>{project.title}</h3><p>{project.description || "暂无项目描述"}</p><span className={`project-source ${project.gitReady ? "connected" : ""}`}><GitBranch />{project.baseBranch || "需要 Git 设置"}</span><div className="progress-row"><span>完成度</span><strong>{progress}%</strong></div><div className="bar-track"><span style={{ width: `${progress}%` }} /></div><div className="project-footer"><span>{project.issueCount ?? 0} Issues</span><span>{project.repositoryMode === "managed" ? "内部仓库" : "加载仓库"}</span></div></button>; })}{!deleted && <button className="project-add" onClick={() => setDialogMode("create")}><Plus /><strong>创建新仓库</strong><span>存储在 ~/.agentforge/workspaces</span></button>}</div>
    <ProjectDialog open={Boolean(dialogMode)} onOpenChange={(open) => !open && setDialogMode(null)} project={null} mode={dialogMode ?? "create"} />
  </div>;
}

function ProjectDetailPage() {
  const { id = "" } = useParams(); const navigate = useNavigate(); const { workspaceId } = useApp(); const [editOpen, setEditOpen] = useState(false); const [issueOpen, setIssueOpen] = useState(false);
  const detail = useQuery({ queryKey: ["project", id], queryFn: () => api<ProjectDetail>(`/projects/${id}`) });
  const git = useQuery({ queryKey: ["project-git", id], queryFn: () => api<ProjectGitDetail>(`/projects/${id}/git`), enabled: Boolean(id) });
  const agents = useQuery({ queryKey: ["agents", workspaceId], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}`) });
  if (!detail.data) return <PageLoading />;
  const { project, issues, statusCounts, progressPercent, activeTaskCount } = detail.data;
  return <div className="page project-detail-page"><button className="back-link" onClick={() => navigate("/projects")}><ArrowLeft />返回项目</button>
    <section className={`project-hero ${project.deletedAt ? "deleted" : ""}`}><div className="project-icon large"><FolderKanban /></div><div><div><h1>{project.title}</h1><StatusPill status={project.deletedAt ? "deleted" : project.status} label={project.deletedAt ? "已删除" : projectLabels[project.status]} /></div><p>{project.description || "暂无项目描述"}</p><span className={`project-source ${project.gitReady ? "connected" : ""}`}><TerminalSquare />{project.sourcePath || "需要完成 Git 设置"}</span></div><div className="project-hero-actions">{!project.deletedAt && <><button className="button secondary" onClick={() => setEditOpen(true)}><Pencil />编辑项目</button><button className="button primary" onClick={() => setIssueOpen(true)}><Plus />新建 Issue</button></>}<RecordLifecycleActions resource="projects" record={project} label={project.title} managed={project.repositoryMode === "managed"} onDone={() => navigate("/projects")} /></div></section>
    <section className="project-summary"><div><span>整体完成度</span><strong>{progressPercent}%</strong><div className="bar-track"><span style={{ width: `${progressPercent}%` }} /></div></div><div><span>全部 Issue</span><strong>{issues.length}</strong><small>{statusCounts.done} 已交付 · {statusCounts.in_review} 待验收</small></div><div><span>活跃执行</span><strong>{activeTaskCount}</strong><small>{statusCounts.in_progress} 个 Issue 进行中</small></div><div><span>阻塞项</span><strong>{statusCounts.blocked}</strong><small>{statusCounts.todo + statusCounts.backlog} 个尚未开始</small></div></section>
    <section className="project-flow"><header><div><h2>交付流</h2><span>项目 Issue 的实时状态分布</span></div></header><div>{ISSUE_STATUSES.filter((status) => status !== "cancelled").map((status) => <div key={status}><span><i className={`status-dot ${status}`} />{issueLabels[status]}</span><div className="bar-track"><span style={{ width: `${issues.length ? statusCounts[status] / issues.length * 100 : 0}%` }} /></div><strong>{statusCounts[status]}</strong></div>)}</div></section>
    {git.data && <ProjectGitPanel detail={git.data} deleted={Boolean(project.deletedAt)} />}
    <section className="project-issues"><header><div><h2>项目 Issues</h2><span>{issues.length} 项工作</span></div>{!project.deletedAt && <button className="button primary small" onClick={() => setIssueOpen(true)}><Plus />添加 Issue</button>}</header><IssueTable issues={issues} /></section>
    <ProjectDialog open={editOpen} onOpenChange={setEditOpen} project={project} mode="edit" />
    {!project.deletedAt && <IssueDialog open={issueOpen} onOpenChange={setIssueOpen} projects={[project]} agents={agents.data} defaultProjectId={project.id} />}
  </div>;
}

function AgentsPage() {
  const { workspaceId, notify } = useApp(); const [open, setOpen] = useState(false); const navigate = useNavigate(); const [searchParams, setSearchParams] = useSearchParams();
  const deleted = searchParams.get("deleted") === "true";
  const agents = useQuery({ queryKey: ["agents", workspaceId, deleted], queryFn: () => api<Agent[]>(`/agents?workspaceId=${workspaceId}&deleted=${deleted}`) });
  const client = useQueryClient();
  const testAgent = useMutation({ mutationFn: (id: string) => api<AgentTestResult>(`/agents/${id}/test`, { method: "POST" }), onSuccess: (result) => { client.invalidateQueries(); notify(result.ok ? `测试成功：${result.message ?? "Agent 已响应"}` : `测试失败：${result.error ?? "Agent 未响应"}`, result.ok ? "ok" : "error"); }, onError: (error: Error) => notify(error.message, "error") });
  return <div className="page"><PageHeader eyebrow="Agent 团队" title="Agents" description="配置本地 Coding Agent，并查看完整执行历史。" actions={<button className="button primary" onClick={() => setOpen(true)}><Plus />新建 Agent</button>} />
    <div className="agents-toolbar"><div className="segmented"><button className={!deleted ? "active" : ""} onClick={() => setSearchParams({})}>当前</button><button className={deleted ? "active" : ""} onClick={() => setSearchParams({ deleted: "true" })}>已删除</button></div><span>{agents.data?.length ?? 0} 个 Agent</span></div>
    {agents.isLoading ? <PageLoading /> : <div className="agent-grid">{agents.data?.map((agent) => <article className={`agent-card ${agent.deletedAt ? "deleted" : ""}`} key={agent.id}><div className={`agent-orb ${agent.provider}`}><Bot /></div><div className="agent-main"><div><h3>{agent.name}</h3><StatusPill status={agent.status} label={agent.deletedAt ? "已删除" : agentLabels[agent.status]} /></div><p>{agent.instructions || "暂无专属工作说明"}</p><div className="agent-tags"><span>{agent.provider}</span><span>{agent.model}</span></div></div><div className="agent-side"><div className="agent-stats"><div><strong>{agent.activeTaskCount ?? 0}</strong><span>活跃 Task</span></div><div><strong>{agent.quota?.planType === "unlimited" ? "∞" : agent.quota?.quotaLimit ?? 0}</strong><span>额度</span></div></div><button type="button" className="agent-open" onClick={() => navigate(`/agents/${agent.id}`)}>查看详情<ChevronRight /></button>{agent.deletedAt ? <div className="deleted-note">可恢复 · {relativeTime(agent.deletedAt)}</div> : <button type="button" className="button secondary small agent-test" disabled={testAgent.isPending && testAgent.variables === agent.id} onClick={() => testAgent.mutate(agent.id)}><Zap />{testAgent.isPending && testAgent.variables === agent.id ? "测试中…" : "打招呼测试"}</button>}</div></article>)}{!agents.data?.length && <Empty text={deleted ? "还没有已删除的 Agent" : "创建第一个 Agent，把 Issue 交给它执行"} />}</div>}
    <AgentDialog open={open} onOpenChange={setOpen} agent={null} />
  </div>;
}

function AgentDetailPage() {
  const { id = "" } = useParams(); const navigate = useNavigate(); const { notify } = useApp(); const client = useQueryClient();
  const [offset, setOffset] = useState(0); const [selectedSession, setSelectedSession] = useState(""); const [editOpen, setEditOpen] = useState(false); const [deleteOpen, setDeleteOpen] = useState(false); const [restoreOpen, setRestoreOpen] = useState(false); const [permanentDeleteOpen, setPermanentDeleteOpen] = useState(false);
  const agent = useQuery({ queryKey: ["agent", id], queryFn: () => api<Agent>(`/agents/${id}`) });
  const sessions = useQuery({ queryKey: ["agent-sessions", id, offset], queryFn: () => api<AgentSessionsPage>(`/agents/${id}/sessions?limit=20&offset=${offset}`) });
  useEffect(() => { if (sessions.data?.items.length && !sessions.data.items.some((item) => item.sessionKey === selectedSession)) setSelectedSession(sessions.data.items[0]!.sessionKey); }, [selectedSession, sessions.data]);
  const session = useQuery({ queryKey: ["agent-session", id, selectedSession], queryFn: () => api<AgentSessionDetail>(`/agents/${id}/sessions/${encodeURIComponent(selectedSession)}`), enabled: Boolean(selectedSession) });
  const testAgent = useMutation({ mutationFn: () => api<AgentTestResult>(`/agents/${id}/test`, { method: "POST" }), onSuccess: (result) => { setOffset(0); setSelectedSession(""); client.invalidateQueries(); notify(result.ok ? `测试成功：${result.message ?? "Agent 已响应"}` : `测试失败：${result.error ?? "Agent 未响应"}`, result.ok ? "ok" : "error"); }, onError: (error: Error) => notify(error.message, "error") });
  if (!agent.data || !sessions.data) return <PageLoading />;
  const current = agent.data; const stats = sessions.data.stats;
  return <div className={`page agent-detail-page ${current.deletedAt ? "is-deleted" : ""}`}>
    <button className="back-link" onClick={() => navigate(current.deletedAt ? "/agents?deleted=true" : "/agents")}><ArrowLeft />返回 Agents</button>
    <section className="agent-hero"><div className={`agent-orb large ${current.provider}`}><Bot /></div><div className="agent-identity"><div><h1>{current.name}</h1><StatusPill status={current.status} label={current.deletedAt ? "已删除" : agentLabels[current.status]} /></div><p>{current.instructions || "暂无专属工作说明"}</p><div className="agent-tags"><span>{current.provider}</span><span>{current.model}</span><span>最大上下文</span><span>可加入多个聊天室</span></div></div>{current.deletedAt ? <div className="agent-hero-actions"><button className="button secondary" onClick={() => setRestoreOpen(true)}><RotateCcw />恢复</button><button className="button danger" onClick={() => setPermanentDeleteOpen(true)}><Trash2 />彻底删除</button></div> : <div className="agent-hero-actions"><button className="button secondary" onClick={() => testAgent.mutate()} disabled={testAgent.isPending}><Zap />{testAgent.isPending ? "测试中…" : "打招呼测试"}</button><button className="button secondary" onClick={() => setEditOpen(true)}><Pencil />编辑</button><button className="button danger" onClick={() => setDeleteOpen(true)}><Trash2 />删除</button></div>}</section>
    <section className="agent-metrics"><div><MessageSquare /><span>会话</span><strong>{stats.totalSessions}</strong></div><div><CircleCheck /><span>成功率</span><strong>{stats.successRate}%</strong></div><div><Wrench /><span>工具调用</span><strong>{stats.toolCallCount}</strong></div><div><Activity /><span>执行尝试</span><strong>{stats.totalTasks + stats.greetingCount}</strong></div></section>
    <div className="agent-history-layout"><aside className="session-sidebar"><header><div><h2>历史会话</h2><span>{sessions.data.total} 个会话</span></div><button type="button" className={`icon-button refresh-button ${sessions.isFetching || session.isFetching ? "is-loading" : ""}`} disabled={sessions.isFetching || session.isFetching} aria-label="刷新历史会话" title="刷新历史会话" onClick={async () => { const [sessionListResult, sessionResult] = await Promise.all([sessions.refetch(), session.refetch()]); if (sessionListResult.isError || sessionResult.isError) notify("刷新会话失败", "error"); else notify("历史会话已刷新"); }}><RefreshCw /></button></header><div className="session-list">{sessions.data.items.map((item) => <button key={item.sessionKey} className={selectedSession === item.sessionKey ? "active" : ""} onClick={() => setSelectedSession(item.sessionKey)}><div><strong>{item.issueTitle}</strong><StatusPill status={item.status} label={taskLabels[item.status]} /></div><span>{relativeTime(item.updatedAt)} · {item.kind === "greeting" ? "连通性测试" : `${item.taskCount} 次尝试`}</span><small>{item.eventCount} 事件 · {item.toolCallCount} 工具 · {formatTokens(item.totalTokens)}</small><ChevronRight /></button>)}{!sessions.data.items.length && <Empty compact text="这个 Agent 还没有执行历史" />}</div>{sessions.data.total > sessions.data.limit && <div className="session-pagination"><button disabled={offset === 0} onClick={() => { setSelectedSession(""); setOffset(Math.max(0, offset - 20)); }}>上一页</button><span>{Math.floor(offset / 20) + 1} / {Math.ceil(sessions.data.total / 20)}</span><button disabled={!sessions.data.hasMore} onClick={() => { setSelectedSession(""); setOffset(offset + 20); }}>下一页</button></div>}</aside><main className="session-panel">{session.isLoading ? <PageLoading /> : session.data ? <SessionTimeline agentId={id} detail={session.data} /> : <Empty text="选择一个会话查看完整执行记录" />}</main></div>
    <AgentDialog open={editOpen} onOpenChange={setEditOpen} agent={current} />
    <AgentDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen} agent={current} onDeleted={() => { client.invalidateQueries(); navigate("/agents?deleted=true"); }} />
    <AgentRestoreDialog open={restoreOpen} onOpenChange={setRestoreOpen} agent={current} onRestored={() => { client.invalidateQueries(); navigate("/agents"); }} />
    <AgentPermanentDeleteDialog open={permanentDeleteOpen} onOpenChange={setPermanentDeleteOpen} agent={current} onDeleted={() => { navigate("/agents?deleted=true"); client.invalidateQueries({ queryKey: ["agents"] }); }} />
  </div>;
}

function SessionTimeline({ agentId, detail }: { agentId: string; detail: AgentSessionDetail }) {
  const [expandThinking, setExpandThinking] = useState(false); const [debugOpen, setDebugOpen] = useState(false);
  useEffect(() => { setExpandThinking(false); setDebugOpen(false); }, [detail.sessionKey]);
  const taskMap = useMemo(() => new Map(detail.tasks.map((task) => [task.id, task])), [detail.tasks]);
  return <><header className="session-panel-header"><div><span>{detail.kind === "greeting" ? "Agent 连通性测试" : detail.sessionId ? `Session ${shortSession(detail.sessionId)}` : "临时会话"}</span><h2>{detail.kind === "greeting" ? "打招呼测试" : detail.tasks.at(-1)?.issueTitle}</h2><p>{detail.kind === "greeting" ? `1 次问候 · ${detail.eventCount} 个事件` : `${detail.tasks.length} 次 Task 尝试 · ${detail.eventCount} 个事件`}</p></div><div className="session-header-actions">{detail.kind === "task" && <button className="button secondary small" onClick={() => setExpandThinking((value) => !value)}><BrainCircuit />{expandThinking ? "折叠 Thinking" : "展开全部 Thinking"}</button>}<button className="button secondary small" onClick={() => setDebugOpen(true)}><Bug />调试信息{detail.rawEventCount ? ` ${detail.rawEventCount}` : ""}</button></div></header><div className="execution-timeline">{detail.transcript.map((item) => {
    const task = taskMap.get(item.taskId);
    if (item.type === "message") return <TimelineBubble key={item.id} role={item.role === "user" ? "user" : "agent"} icon={item.role === "user" ? <MessageSquare /> : <Bot />} label={item.role === "user" ? "用户请求" : "Agent"} createdAt={item.createdAt}>{item.role === "agent" ? <MarkdownMessage text={item.text} /> : item.text}</TimelineBubble>;
    if (item.type === "thinking") return <details className="timeline-details thinking" open={expandThinking} key={item.id}><summary><BrainCircuit /><span>Thinking</span><time>{relativeTime(item.createdAt)}</time><ChevronDown /></summary><div className="timeline-detail-body text-body">{item.text}</div></details>;
    if (item.type === "tool") return <ToolTimelineEntry key={item.id} item={item} />;
    if (item.type === "task_boundary") return <div className="task-boundary" key={item.id}><span className={`status-dot ${item.status}`} /><strong>{task ? shortId(task.id) : "Task"}</strong><span>{taskLabels[item.status]}</span><time>{relativeTime(item.createdAt)}</time></div>;
    if (item.type === "usage") return <div className="timeline-usage" key={item.id}><BarChart3 /><span>Token 用量</span><strong>{formatTokens(item.totalTokens)}</strong><small>输入 {formatTokens(item.inputTokens)} · 输出 {formatTokens(item.outputTokens)}</small></div>;
    if (item.type === "greeting_result") return <div className={`greeting-result ${item.ok ? "ok" : "failed"}`} key={item.id}>{item.ok ? <CircleCheck /> : <AlertTriangle />}<div><strong>{item.ok ? "测试成功" : "测试失败"}</strong><span>耗时 {item.durationMs} ms</span></div><time>{relativeTime(item.createdAt)}</time></div>;
    if (item.type === "delivery") return <DeliveryEvidenceCard event={{ id: item.id, taskId: item.taskId, eventType: "delivery_evidence", payload: item.evidence, createdAt: item.createdAt }} key={item.id} />;
    if (item.type === "error") return <details className="timeline-details diagnostic" open key={item.id}><summary><AlertTriangle /><span>{item.source === "stderr" ? "stderr 诊断" : item.source === "delivery_evidence_error" ? "交付证据错误" : "执行错误"}</span><time>{relativeTime(item.createdAt)}</time><ChevronDown /></summary><pre>{item.message}</pre></details>;
    return null;
  })}{!detail.transcript.length && <Empty text="这个会话没有可展示的对话内容，可打开调试信息查看原始事件。" />}</div><SessionDebugDrawer agentId={agentId} sessionKey={detail.sessionKey} open={debugOpen} onOpenChange={setDebugOpen} /></>;
}

function MarkdownMessage({ text }: { text: string }) { return <div className="markdown-message"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ children, node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a> }}>{text}</ReactMarkdown></div>; }
function TimelineBubble({ role, icon, label, createdAt, children }: { role: "user" | "agent"; icon: ReactNode; label: string; createdAt: string; children: ReactNode }) { return <div className={`timeline-bubble ${role}`}><div className="timeline-bubble-icon">{icon}</div><div><header><strong>{label}</strong><time>{relativeTime(createdAt)}</time></header><div>{children}</div></div></div>; }
function ToolTimelineEntry({ item }: { item: Extract<AgentTranscriptItem, { type: "tool" }> }) { const labels = { started: "执行中", completed: "已完成", failed: "失败" }; return <details className="timeline-details tool"><summary><Wrench /><span>{item.name}{item.summary ? <small>{item.summary}</small> : null}</span><b className={item.status}>{labels[item.status]}</b><time>{relativeTime(item.createdAt)}</time><ChevronDown /></summary><div className="tool-detail"><label>输入</label><pre>{formatPayload(item.input)}</pre><label>{item.status === "failed" ? "错误输出" : "输出"}</label><pre>{item.output === null ? "等待输出" : formatPayload(item.output)}</pre>{item.updatedAt !== item.createdAt && <small>完成于 {relativeTime(item.updatedAt)}</small>}</div></details>; }

function SessionDebugDrawer({ agentId, sessionKey, open, onOpenChange }: { agentId: string; sessionKey: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { notify } = useApp(); const [eventType, setEventType] = useState(""); const [offset, setOffset] = useState(0);
  useEffect(() => { setEventType(""); setOffset(0); }, [sessionKey]);
  const query = useQuery({ queryKey: ["agent-session-events", agentId, sessionKey, eventType, offset], queryFn: () => api<AgentSessionEventsPage>(`/agents/${agentId}/sessions/${encodeURIComponent(sessionKey)}/events?limit=50&offset=${offset}${eventType ? `&eventType=${encodeURIComponent(eventType)}` : ""}`), enabled: open, placeholderData: (previous) => previous });
  const copy = async (event: TaskEvent) => { try { await navigator.clipboard.writeText(formatPayload(event.payload)); notify("事件 JSON 已复制"); } catch { notify("复制失败，请手动选择内容", "error"); } };
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="debug-drawer"><header><div><Dialog.Title>会话调试信息</Dialog.Title><Dialog.Description>完整 Provider 与规范化事件，仅在需要排查时加载。</Dialog.Description></div><Dialog.Close className="icon-button" aria-label="关闭调试信息"><X /></Dialog.Close></header><div className="debug-toolbar"><select value={eventType} onChange={(event) => { setEventType(event.target.value); setOffset(0); }}><option value="">全部事件</option>{query.data?.eventTypes.map((type) => <option value={type} key={type}>{type}</option>)}</select><span>{query.data ? `${query.data.total} 条` : "加载中…"}</span></div><div className="debug-event-list">{query.isLoading ? <PageLoading /> : query.data?.items.map((event) => <details className="debug-event" key={event.id}><summary><div><FileJson /><strong>{event.eventType}</strong></div><time>{relativeTime(event.createdAt)}</time><button type="button" title="复制 JSON" aria-label={`复制 ${event.eventType} JSON`} onClick={(click) => { click.preventDefault(); click.stopPropagation(); void copy(event); }}><Copy /></button><ChevronDown /></summary><pre>{formatPayload(event.payload)}</pre></details>)}{query.data && !query.data.items.length && <Empty compact text="没有符合条件的事件" />}</div>{query.data && (query.data.offset > 0 || query.data.hasMore) && <div className="debug-pagination"><button type="button" disabled={!query.data.offset} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button><span>{Math.floor(offset / 50) + 1} / {Math.max(1, Math.ceil(query.data.total / 50))}</span><button type="button" disabled={!query.data.hasMore} onClick={() => setOffset(offset + 50)}>下一页</button></div>}</Dialog.Content></Dialog.Portal></Dialog.Root>;
}
function DeliveryEvidenceCard({ event }: { event: TaskEvent }) {
  const evidence = event.payload as DeliveryEvidence; const changed = evidence.files ?? []; const branchChanged = evidence.branchBefore !== evidence.branchAfter; const headChanged = evidence.headBefore !== evidence.headAfter;
  const changeLabels = { added: "新增", modified: "修改", deleted: "删除", renamed: "重命名", reverted: "还原", committed: "已提交" } as const;
  return <details className="delivery-evidence" open><summary><div className="delivery-icon"><FileDiff /></div><div><strong>代码交付证据</strong><span>{evidence.kind === "git" ? "Git 工作区" : "文件目录快照"} · {changed.length ? `${changed.length} 个文件变化` : "未检测到文件变化"}</span></div><time>{relativeTime(event.createdAt)}</time><ChevronDown /></summary><div className="delivery-body"><div className="delivery-meta"><span><GitBranch />{evidence.branchAfter || "非 Git 目录"}{branchChanged ? `（此前 ${evidence.branchBefore || "未知"}）` : ""}</span>{evidence.kind === "git" && <><span>HEAD {shortHash(evidence.headAfter)}{headChanged ? ` · 从 ${shortHash(evidence.headBefore)}` : " · 未产生提交"}</span><span>{evidence.dirtyBefore ? "执行前已有未提交修改" : "执行前工作区干净"}</span><span>{evidence.dirtyAfter ? "执行后存在待提交修改" : "执行后工作区干净"}</span></>}</div>{evidence.truncated && <div className="delivery-warning"><AlertTriangle />目录文件较多，快照已达到采集上限。</div>}{evidence.kind === "git" && evidence.dirtyBefore && <div className="delivery-warning"><AlertTriangle />本次差异已通过执行前后内容指纹计算；工作区原有修改不会仅因存在而计入交付文件。</div>}<div className="delivery-files">{changed.length ? changed.map((file) => <div key={`${file.path}:${file.change}`}><b className={file.change}>{changeLabels[file.change]}</b><span>{file.previousPath ? `${file.previousPath} → ` : ""}{file.path}</span><small>{file.afterStatus ?? file.beforeStatus ?? "commit"}</small></div>) : <div className="delivery-empty"><CircleCheck />Agent 未改变项目文件</div>}</div><details className="delivery-raw"><summary>查看执行后完整工作区状态</summary><pre>{evidence.workingTreeAfter?.length ? evidence.workingTreeAfter.map((file) => `${file.status} ${file.path}`).join("\n") : evidence.kind === "git" ? "clean" : "已采集，目录无文件"}</pre></details></div></details>;
}

function AgentDeleteDialog({ open, onOpenChange, agent, onDeleted }: { open: boolean; onOpenChange: (open: boolean) => void; agent: Agent; onDeleted: () => void }) { const { notify } = useApp(); const remove = useMutation({ mutationFn: () => api<Agent>(`/agents/${agent.id}`, { method: "DELETE" }), onSuccess: () => { notify("Agent 已删除，历史记录已保留"); onOpenChange(false); onDeleted(); }, onError: (error: Error) => notify(error.message, "error") }); return <Modal open={open} onOpenChange={onOpenChange} title={`删除 ${agent.name}`} description="这是软删除操作，之后仍可在“已删除”列表查看完整历史。"><div className="delete-confirm"><div><AlertTriangle /></div><p>该 Agent 负责的 Issue 将自动解除指派；Task、事件、配额、活动记录和工作目录都会保留。若仍有排队或执行中的 Task，删除会被阻止。</p></div><div className="modal-actions"><button className="button secondary" onClick={() => onOpenChange(false)}>取消</button><button className="button danger" disabled={remove.isPending} onClick={() => remove.mutate()}><Trash2 />{remove.isPending ? "删除中…" : "确认删除"}</button></div></Modal>; }

function AgentRestoreDialog({ open, onOpenChange, agent, onRestored }: { open: boolean; onOpenChange: (open: boolean) => void; agent: Agent; onRestored: () => void }) { const { notify } = useApp(); const restore = useMutation({ mutationFn: () => api<Agent>(`/agents/${agent.id}/restore`, { method: "POST" }), onSuccess: () => { notify("Agent 已恢复，可以继续测试和接收任务"); onOpenChange(false); onRestored(); }, onError: (error: Error) => notify(error.message, "error") }); return <Modal open={open} onOpenChange={onOpenChange} title={`恢复 ${agent.name}`} description="恢复后，Agent 会重新出现在当前列表中。"><div className="delete-confirm restore-confirm"><div><RotateCcw /></div><p>历史会话和配置保持不变，状态将恢复为空闲。若当前列表已有同名 Agent，需要先修改名称后才能恢复。</p></div><div className="modal-actions"><button className="button secondary" onClick={() => onOpenChange(false)}>取消</button><button className="button primary" disabled={restore.isPending} onClick={() => restore.mutate()}><RotateCcw />{restore.isPending ? "恢复中…" : "确认恢复"}</button></div></Modal>; }

function AgentPermanentDeleteDialog({ open, onOpenChange, agent, onDeleted }: { open: boolean; onOpenChange: (open: boolean) => void; agent: Agent; onDeleted: () => void }) { const { notify } = useApp(); const [confirmation, setConfirmation] = useState(""); useEffect(() => { if (!open) setConfirmation(""); }, [open]); const remove = useMutation({ mutationFn: () => api<AgentPermanentDeleteResult>(`/agents/${agent.id}/permanent`, { method: "DELETE" }), onSuccess: (result) => { notify(`Agent 已彻底删除${result.removedWorkDirCount ? `，并清理 ${result.removedWorkDirCount} 个工作目录` : ""}`); onOpenChange(false); onDeleted(); }, onError: (error: Error) => notify(error.message, "error") }); return <Modal open={open} onOpenChange={onOpenChange} title={`彻底删除 ${agent.name}`} description="此操作不可撤销，删除后无法恢复。"><div className="delete-confirm permanent-confirm"><div><AlertTriangle /></div><p>Agent、Task、完整事件、问候记录、配额和关联活动都会被删除；安全范围内的工作目录也会清理。Issue 内容会保留，但不再关联此 Agent。</p></div><label className="confirm-name"><span>输入 <strong>{agent.name}</strong> 确认</span><input autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder={agent.name} /></label><div className="modal-actions"><button className="button secondary" onClick={() => onOpenChange(false)}>取消</button><button className="button danger" disabled={remove.isPending || confirmation !== agent.name} onClick={() => remove.mutate()}><Trash2 />{remove.isPending ? "彻底删除中…" : "永久删除"}</button></div></Modal>; }

function RunsPage() {
  const { workspaceId } = useApp();
  const active = useQuery({ queryKey: ["runs", workspaceId, "active"], queryFn: () => api<ExecutionRunSummary[]>(`/runs?workspaceId=${workspaceId}&scope=active`) });
  const attention = useQuery({ queryKey: ["runs", workspaceId, "attention"], queryFn: () => api<ExecutionRunSummary[]>(`/runs?workspaceId=${workspaceId}&scope=attention`) });
  const refresh = () => { void active.refetch(); void attention.refetch(); };
  return <div className="page runs-page"><PageHeader eyebrow="执行中心" title="运行中心" description="只关注正在工作的 Agent，以及需要你处理的失败执行。" actions={<button className="button secondary" onClick={refresh}><RefreshCw />刷新</button>} />
    <section className="run-section"><header><div><span className="run-section-icon active"><PlayCircle /></span><div><h2>正在运行</h2><p>排队、派发和执行中的工作</p></div></div><b>{active.data?.length ?? 0}</b></header>{active.isLoading ? <PageLoading /> : <RunList runs={active.data ?? []} emptyText="当前没有 Agent 在运行" />}</section>
    <section className="run-section attention"><header><div><span className="run-section-icon failed"><AlertTriangle /></span><div><h2>需要处理</h2><p>最新一次执行失败、尚未成功重试的 Issue</p></div></div><b>{attention.data?.length ?? 0}</b></header>{attention.isLoading ? <PageLoading /> : <RunList runs={attention.data ?? []} emptyText="没有需要处理的失败执行" />}</section>
  </div>;
}

function RunList({ runs, compact = false, emptyText = "没有需要关注的执行", onSteer }: { runs: ExecutionRunSummary[]; compact?: boolean; emptyText?: string; onSteer?: (run: ExecutionRunSummary) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!runs.length) return <Empty compact={compact} text={emptyText} />;
  return <><div className={`run-list ${compact ? "compact" : ""}`}>{runs.map((run) => <RunCard run={run} compact={compact} onOpen={() => setSelected(run.taskId)} onSteer={onSteer ? () => onSteer(run) : undefined} key={run.taskId} />)}</div><RunDrawer taskId={selected} open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)} /></>;
}

function RunCard({ run, compact, onOpen, onSteer }: { run: ExecutionRunSummary; compact: boolean; onOpen: () => void; onSteer?: () => void }) {
  const { notify } = useApp(); const client = useQueryClient(); const navigate = useNavigate();
  const act = useMutation({ mutationFn: (kind: "cancel" | "retry") => api(`/tasks/${run.taskId}/${kind}`, { method: "POST", ...(kind === "retry" ? { body: "{}" } : {}) }), onSuccess: (_data, kind) => { client.invalidateQueries(); notify(kind === "cancel" ? "执行已取消" : "已创建重试执行"); }, onError: (error: Error) => notify(error.message, "error") });
  return <article className={`run-card ${run.status} ${compact ? "compact" : ""}`}><button className="run-card-main" onClick={onOpen}><span className={`run-pulse ${run.status}`}><Activity /></span><div className="run-card-copy"><div><StatusPill status={run.status} label={taskLabels[run.status]} /><span>{run.project?.title ?? "无项目"}</span></div><h3>{run.issue.title}</h3><p>{run.error || `${run.agent.name} · ${run.branch ?? "等待分支"}`}</p></div><div className="run-card-time"><strong>{run.status === "running" ? elapsedTime(run.startedAt ?? run.createdAt) : relativeTime(run.createdAt)}</strong><span>{run.workDir ? compactWorkPath(run.workDir, null) : "等待工作目录"}</span></div></button>{onSteer && ["queued", "dispatched", "running"].includes(run.status) && <div className="run-steer"><button onClick={onSteer}><MessageSquare />发送指令</button></div>}{!compact && <footer><button onClick={() => navigate(`/issues/${run.issue.id}`)}><ChevronRight />打开 Issue</button>{["queued", "dispatched", "running"].includes(run.status) && <button className="danger" disabled={act.isPending} onClick={() => act.mutate("cancel")}><X />取消</button>}{run.status === "failed" && <button className="primary" disabled={act.isPending} onClick={() => act.mutate("retry")}><RefreshCw />重试</button>}</footer>}</article>;
}

function TaskMini({ task }: { task: Task }) { const [open, setOpen] = useState(false); return <><button className={`task-mini ${task.status}`} onClick={() => setOpen(true)}><span className={`task-indicator ${task.status}`}><Activity /></span><div><strong>{taskLabels[task.status]}</strong><span>{task.agentName} · {relativeTime(task.createdAt)}</span>{task.error && <small>{task.error}</small>}</div><ChevronRight /></button><RunDrawer taskId={task.id} open={open} onOpenChange={setOpen} manage /></>; }

function RunDrawer({ taskId, open, onOpenChange, manage = false }: { taskId: string | null; open: boolean; onOpenChange: (open: boolean) => void; manage?: boolean }) {
  const navigate = useNavigate(); const { notify } = useApp(); const client = useQueryClient(); const [debugOpen, setDebugOpen] = useState(false);
  const detail = useQuery({ queryKey: ["run", taskId], queryFn: () => api<ExecutionRunDetail>(`/runs/${taskId}`), enabled: open && Boolean(taskId) });
  const act = useMutation({ mutationFn: (kind: "cancel" | "retry") => api(`/tasks/${taskId}/${kind}`, { method: "POST", ...(kind === "retry" ? { body: "{}" } : {}) }), onSuccess: (_data, kind) => { client.invalidateQueries(); notify(kind === "cancel" ? "执行已取消" : "已创建重试执行"); onOpenChange(false); }, onError: (error: Error) => notify(error.message, "error") });
  const run = detail.data;
  return <><Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="run-drawer"><header className="run-drawer-header"><div><Dialog.Title>{run?.issue.title ?? "运行摘要"}</Dialog.Title><Dialog.Description>{run ? `${run.agent.name} · ${shortId(run.taskId)}` : "正在整理执行结果…"}</Dialog.Description></div><Dialog.Close className="icon-button" aria-label="关闭运行摘要"><X /></Dialog.Close></header>{!run ? <PageLoading /> : <div className="run-drawer-body"><div className="run-identity"><StatusPill status={run.deletedAt ? "deleted" : run.status} label={run.deletedAt ? "已归档" : taskLabels[run.status]} /><span><FolderKanban />{run.project?.title ?? "无项目"}</span><span><Bot />{run.agent.name}</span><span><Clock3 />{runDuration(run)}</span></div>{run.deletedAt && <div className="readonly-notice">此执行已归档，仅保留用于追溯。</div>}{run.error && <div className="run-error"><AlertTriangle /><div><strong>执行失败</strong><pre>{run.error}</pre></div></div>}<section className="run-summary-block"><h3>执行结果</h3>{run.resultSummary ? <MarkdownMessage text={run.resultSummary} /> : <p className="muted">Agent 尚未产生最终回复。</p>}</section>{run.tools.length > 0 && <section className="run-summary-block"><h3>关键工具 <span>{run.tools.length}</span></h3><div className="run-tools">{run.tools.map((tool) => <details className={`run-tool ${tool.status}`} key={tool.id}><summary><Wrench /><span><strong>{tool.name}</strong><small>{tool.summary ?? "查看调用详情"}</small></span><b>{tool.status === "failed" ? "失败" : tool.status === "completed" ? "完成" : "执行中"}</b><ChevronDown /></summary><div><label>输入</label><pre>{formatPayload(tool.input)}</pre><label>{tool.status === "failed" ? "错误输出" : "输出"}</label><pre>{tool.output == null ? "等待输出" : formatPayload(tool.output)}</pre></div></details>)}</div></section>}{run.gitCommits.length > 0 && <section className="run-summary-block"><h3>Git 交付</h3><div className="task-commits">{run.gitCommits.map((commit) => <div key={commit.id}><GitBranch /><code>{shortHash(commit.commitSha)}</code><span>{commit.subject}</span>{commit.systemGenerated && <b>AgentForge</b>}</div>)}</div></section>}{run.delivery && <DeliveryEvidenceCard event={{ id: `${run.taskId}:delivery`, taskId: run.taskId, eventType: "delivery_evidence", payload: run.delivery, createdAt: run.completedAt ?? run.createdAt }} />}<div className="run-drawer-actions"><button className="button secondary" onClick={() => navigate(`/issues/${run.issue.id}`)}><ChevronRight />查看 Issue</button><button className="button secondary" onClick={() => navigate(`/agents/${run.agent.id}`)}><MessageSquare />查看 Agent 会话</button><button className="button secondary" onClick={() => setDebugOpen(true)}><Bug />调试信息 {run.eventCount}</button>{!run.deletedAt && ["queued", "dispatched", "running"].includes(run.status) && <button className="button danger" disabled={act.isPending} onClick={() => act.mutate("cancel")}><X />取消执行</button>}{!run.deletedAt && ["failed", "cancelled", "completed"].includes(run.status) && <button className="button primary" disabled={act.isPending} onClick={() => act.mutate("retry")}><RefreshCw />重新执行</button>}</div>{manage && <div className="run-manage"><RecordLifecycleActions resource="tasks" record={{ id: run.taskId, deletedAt: run.deletedAt, deletedByType: run.deletedByType }} label={shortId(run.taskId)} onDone={() => onOpenChange(false)} /></div>}</div>}</Dialog.Content></Dialog.Portal></Dialog.Root><RunDebugDrawer taskId={taskId} open={debugOpen} onOpenChange={setDebugOpen} /></>;
}

function RunDebugDrawer({ taskId, open, onOpenChange }: { taskId: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [eventType, setEventType] = useState(""); const [offset, setOffset] = useState(0);
  useEffect(() => { if (!open) { setEventType(""); setOffset(0); } }, [open]);
  const query = useQuery({ queryKey: ["run-events", taskId, eventType, offset], queryFn: () => api<ExecutionRunEventsPage>(`/runs/${taskId}/events?limit=50&offset=${offset}${eventType ? `&eventType=${encodeURIComponent(eventType)}` : ""}`), enabled: open && Boolean(taskId) });
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="debug-drawer"><header><div><Dialog.Title>运行调试信息</Dialog.Title><Dialog.Description>完整生命周期与 Provider 事件，仅用于排查。</Dialog.Description></div><Dialog.Close className="icon-button" aria-label="关闭调试信息"><X /></Dialog.Close></header><div className="debug-toolbar"><select value={eventType} onChange={(event) => { setEventType(event.target.value); setOffset(0); }}><option value="">全部事件</option>{query.data?.eventTypes.map((type) => <option value={type} key={type}>{type}</option>)}</select><span>{query.data ? `${query.data.total} 条` : "加载中…"}</span></div><div className="debug-event-list">{query.isLoading ? <PageLoading /> : query.data?.items.map((event) => <details className="debug-event" key={event.id}><summary><div><FileJson /><strong>{event.eventType}</strong></div><time>{relativeTime(event.createdAt)}</time><ChevronDown /></summary><pre>{formatPayload(event.payload)}</pre></details>)}{query.data && !query.data.items.length && <Empty compact text="没有符合条件的事件" />}</div>{query.data && (query.data.offset > 0 || query.data.hasMore) && <div className="debug-pagination"><button disabled={!query.data.offset} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button><span>{Math.floor(offset / 50) + 1}</span><button disabled={!query.data.hasMore} onClick={() => setOffset(offset + 50)}>下一页</button></div>}</Dialog.Content></Dialog.Portal></Dialog.Root>;
}

function IssueDialog({ open, onOpenChange, projects, agents, defaultProjectId = "" }: { open: boolean; onOpenChange: (open: boolean) => void; projects?: Project[]; agents?: Agent[]; defaultProjectId?: string }) {
  const { workspaceId, notify } = useApp(); const client = useQueryClient();
  const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [acceptanceCriteria, setAcceptanceCriteria] = useState<AcceptanceCriterion[]>([]); const [priority, setPriority] = useState<IssuePriority>("medium"); const [executionMode, setExecutionMode] = useState<Issue["executionMode"]>("change"); const [projectId, setProjectId] = useState(defaultProjectId); const [assigneeId, setAssigneeId] = useState("");
  useEffect(() => { if (open) setProjectId(defaultProjectId); }, [defaultProjectId, open]);
  const save = useMutation({ mutationFn: () => api<Issue>("/issues", { method: "POST", body: JSON.stringify({ workspaceId, title, description, acceptanceCriteria: acceptanceCriteria.map((criterion) => ({ ...criterion, text: criterion.text.trim() })).filter((criterion) => criterion.text), priority, executionMode, projectId: projectId || null, assigneeId: assigneeId || null }) }), onSuccess: () => { client.invalidateQueries({ queryKey: ["issues"] }); client.invalidateQueries({ queryKey: ["project"] }); client.invalidateQueries({ queryKey: ["projects"] }); client.invalidateQueries({ queryKey: ["overview"] }); notify("Issue 已创建"); setTitle(""); setDescription(""); setAcceptanceCriteria([]); setExecutionMode("change"); onOpenChange(false); }, onError: (error: Error) => notify(error.message, "error") });
  return <Modal open={open} onOpenChange={onOpenChange} title="新建 Issue" description="代码变更使用独立分支；简单查询可直接在项目根目录只读执行。"><form className="form-grid" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}><Field label="标题" wide><input autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：完成项目概览页" /></Field><Field label="描述" wide><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="补充背景和工作范围…" /></Field><Field label="验收标准" wide><AcceptanceCriteriaEditor immediate items={acceptanceCriteria} onSave={setAcceptanceCriteria} /></Field><Field label="优先级"><select value={priority} onChange={(event) => setPriority(event.target.value as IssuePriority)}>{ISSUE_PRIORITIES.map((value) => <option key={value} value={value}>{priorityLabels[value]}</option>)}</select></Field><Field label="执行模式"><select value={executionMode} onChange={(event) => setExecutionMode(event.target.value as Issue["executionMode"])}><option value="change">代码变更（创建分支）</option><option value="read_only">只读查询（不创建分支）</option></select></Field><Field label="项目"><select value={projectId} onChange={(event) => { setProjectId(event.target.value); if (!event.target.value) setAssigneeId(""); }}><option value="">无项目（仅记录需求）</option>{projects?.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></Field><Field label="负责人" wide><select disabled={!projectId} value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}><option value="">{projectId ? "稍后分配" : "请先选择 Git 项目"}</option>{agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {agent.provider}</option>)}</select>{executionMode === "read_only" && projectId && <small className="field-hint">Agent 会在项目根目录的基准分支运行；任何文件、分支或提交变化都会使 Task 失败。</small>}{!projectId && <small className="field-hint">无项目 Issue 不能创建或执行 Task。</small>}</Field><FormActions onCancel={() => onOpenChange(false)} pending={save.isPending} /></form></Modal>;
}

function ProjectDialog({ open, onOpenChange, project, mode }: { open: boolean; onOpenChange: (open: boolean) => void; project: Project | null; mode: "create" | "load" | "edit" }) {
  const { workspaceId, notify } = useApp(); const client = useQueryClient(); const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [sourcePath, setSourcePath] = useState(""); const [status, setStatus] = useState(project?.status ?? "planned"); const [preflight, setPreflight] = useState<GitPreflight | null>(null); const [confirmInit, setConfirmInit] = useState(false);
  useEffect(() => { setTitle(project?.title ?? ""); setDescription(project?.description ?? ""); setSourcePath(""); setStatus(project?.status ?? "planned"); setPreflight(null); setConfirmInit(false); }, [project, open, mode]);
  const save = useMutation({ mutationFn: async () => {
    if (mode === "edit" && project) return api(`/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ title, description, status }) });
    if (mode === "load") {
      const state = await api<GitPreflight>("/projects/preflight", { method: "POST", body: JSON.stringify({ sourcePath }) }); setPreflight(state);
      if (state.initializationRequired && !confirmInit) throw new InitializationConfirmation();
      return api("/projects", { method: "POST", body: JSON.stringify({ workspaceId, mode: "load", sourcePath, description, initializeNonGit: state.initializationRequired }) });
    }
    return api("/projects", { method: "POST", body: JSON.stringify({ workspaceId, mode: "create", title, description }) });
  }, onSuccess: () => { client.invalidateQueries(); notify(mode === "edit" ? "项目已更新" : mode === "load" ? "项目已加载" : "Git 仓库已创建"); onOpenChange(false); }, onError: (error: Error) => { if (error instanceof InitializationConfirmation) { setConfirmInit(true); return; } notify(error.message, "error"); } });
  const modalTitle = mode === "edit" ? "编辑项目" : mode === "load" ? "加载已有项目" : "新建 Git 项目";
  return <Modal open={open} onOpenChange={onOpenChange} title={modalTitle} description={mode === "load" ? "只需指定仓库根目录；项目名自动使用目录名。" : mode === "create" ? "仓库将创建在 ~/.agentforge/workspaces/<项目名>。" : "仓库路径和基准分支创建后不可修改。"}><form className="form-grid" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>{mode !== "load" && <Field label="项目名称" wide><input required value={title} onChange={(event) => setTitle(event.target.value)} /></Field>}{mode === "load" && <Field label="项目根目录" wide><input autoFocus required value={sourcePath} onChange={(event) => { setSourcePath(event.target.value); setPreflight(null); setConfirmInit(false); }} placeholder="/Users/you/Projects/my-app" /><small className="field-hint">必须是绝对路径；已有 Git 仓库需工作树干净且位于正常分支。</small></Field>}<Field label="描述" wide><textarea value={description} onChange={(event) => setDescription(event.target.value)} /></Field>{mode === "edit" && <Field label="状态" wide><select value={status} onChange={(event) => setStatus(event.target.value as Project["status"])}>{PROJECT_STATUSES.map((value) => <option value={value} key={value}>{projectLabels[value]}</option>)}</select></Field>}{preflight && <div className={`git-preflight ${preflight.initializationRequired ? "warning" : "ready"}`}><GitBranch /><div><strong>{preflight.initializationRequired ? preflight.isGit ? "该 Git 仓库尚无基线提交" : "该目录尚未使用 Git" : `${preflight.branch} · ${shortHash(preflight.head)}`}</strong><span>{preflight.initializationRequired ? preflight.isGit ? "再次确认后将加入现有文件并创建基线提交。" : "再次确认后将执行 git init、加入现有文件并创建基线提交。" : `${preflight.clean ? "工作树干净" : "存在未提交改动"} · ${preflight.sourcePath}`}</span></div></div>}<FormActions onCancel={() => onOpenChange(false)} pending={save.isPending} disabled={mode === "load" ? !sourcePath.trim() : !title.trim()} /></form></Modal>;
}

class InitializationConfirmation extends Error {}

function ProjectGitPanel({ detail, deleted }: { detail: ProjectGitDetail; deleted: boolean }) {
  const navigate = useNavigate(); const { notify } = useApp();
  const copyPath = async (path: string | null) => { if (!path) return; await navigator.clipboard.writeText(path); notify("工作目录已复制"); };
  return <section className={`git-panel topology-panel ${deleted ? "deleted" : ""}`}><header><div><GitBranch /><div><h2>Agent 工作拓扑</h2><span>{detail.sourcePath ?? "仓库不可用"}</span></div></div><div className="topology-header-status"><span><i className={`status-dot ${detail.activeWork.some((work) => work.status === "running") ? "working" : "idle"}`} />{detail.activeWork.length} 个活跃 Agent</span><StatusPill status={detail.available && detail.clean ? "completed" : "blocked"} label={detail.available ? detail.clean ? "工作树干净" : "存在改动" : "不可用"} /></div></header>
    <div className={`work-topology ${deleted ? "is-readonly" : ""}`}>
      <div className="topology-repository"><div className="topology-repository-icon"><FolderKanban /></div><div><span>项目仓库</span><strong>{detail.sourcePath?.split("/").filter(Boolean).at(-1) ?? "不可用"}</strong><code>{detail.currentBranch ?? detail.baseBranch ?? "—"} · {shortHash(detail.head)}</code></div><b className={detail.clean ? "clean" : "dirty"}>{detail.clean ? "CLEAN" : "DIRTY"}</b></div>
      {detail.activeWork.length ? <div className="topology-work-area"><div className="topology-tracks">{detail.activeWork.map((work) => <TopologyTrack work={work} sourcePath={detail.sourcePath} deleted={deleted} onAgent={() => navigate(`/agents/${work.agent.id}`)} onIssue={() => navigate(`/issues/${work.issue.id}`)} onCopy={() => copyPath(work.workspace.path)} key={work.taskId} />)}</div><svg className="topology-convergence" viewBox={`0 0 100 ${Math.max(84, detail.activeWork.length * 92)}`} preserveAspectRatio="none" aria-hidden="true">{detail.activeWork.map((work, index) => <path className={deleted ? "" : work.status} d={`M 0 ${index * 92 + 43} C 48 ${index * 92 + 43}, 48 ${Math.max(84, detail.activeWork.length * 92) / 2}, 100 ${Math.max(84, detail.activeWork.length * 92) / 2}`} key={work.taskId} />)}</svg></div> : <div className="topology-empty"><Bot /><div><strong>当前没有 Agent 在此项目工作</strong><span>任务派发后，这里会实时显示 Agent、分支和工作目录。</span></div></div>}
    </div>
    <details className="git-details" open><summary><div><GitBranch /><span><strong>仓库详情</strong><small>分支、工作目录与 Git 操作记录</small></span></div><ChevronDown /></summary><div className="git-summary"><div><span>基准分支</span><strong>{detail.baseBranch ?? "—"}</strong></div><div><span>当前分支</span><strong>{detail.currentBranch ?? "—"}</strong></div><div><span>HEAD</span><strong><code>{shortHash(detail.head)}</code></strong></div><div><span>Issue 分支</span><strong>{detail.issues.filter((issue) => issue.executionMode === "change").length}</strong></div></div><div className="git-grid"><details className="git-subdetails"><summary><span>Issue 执行目录</span><b>{detail.issues.length}</b><ChevronDown /></summary><div>{detail.issues.length ? detail.issues.map((issue) => <article className="git-issue-row" key={issue.id}><span className={`status-dot ${issue.mergedCommit ? "done" : issue.worktreeExists ? "in_progress" : "todo"}`} /><div><strong>{issue.title}</strong><code>{issue.executionMode === "read_only" ? "只读 · 基准分支" : issue.branch ?? "未配置分支"}</code></div><span>{issue.executionMode === "read_only" ? "项目根目录只读执行" : issue.mergedCommit ? `已合并 ${shortHash(issue.mergedCommit)}` : issue.worktreeExists ? "项目内并发 worktree" : "项目根目录执行"}</span></article>) : <Empty compact text="还没有 Issue" />}</div></details><details className="git-subdetails"><summary><span>Git 操作历史</span><b>{detail.totalOperations}</b><ChevronDown /></summary><div>{detail.operations.length ? detail.operations.map((operation) => <details className={`git-operation ${operation.status}`} key={operation.id}><summary><GitBranch /><span>{operation.kind}</span><b>{operation.status}</b><time>{relativeTime(operation.createdAt)}</time><ChevronDown /></summary><div><code>{operation.command.join(" ")}</code>{operation.stdout && <pre>{operation.stdout}</pre>}{operation.stderr && <pre className="error-text">{operation.stderr}</pre>}<small>{shortHash(operation.headBefore)} → {shortHash(operation.headAfter)}</small></div></details>) : <Empty compact text="暂无 Git 操作" />}</div></details></div></details>
  </section>;
}

function TopologyTrack({ work, sourcePath, deleted, onAgent, onIssue, onCopy }: { work: ProjectActiveWork; sourcePath: string | null; deleted: boolean; onAgent: () => void; onIssue: () => void; onCopy: () => void }) {
  const stateLabel = work.status === "running" ? "执行中" : work.status === "dispatched" ? "已派发" : "排队中";
  const directoryLabel = work.workspace.kind === "project_root" ? "项目根目录" : work.workspace.kind === "worktree" ? "并发 worktree" : "等待调度目录";
  const pathLabel = compactWorkPath(work.workspace.path, sourcePath);
  return <article className={`topology-track ${deleted ? "" : work.status}`}><button className="topology-node topology-agent" onClick={onAgent}><span className={`agent-orb mini ${work.agent.provider}`}><Bot /></span><span><small>AGENT · {stateLabel}</small><strong>{work.agent.name}</strong><code>{work.agent.provider} · {work.agent.model}</code></span><i /></button><TopologyLink status={deleted ? "" : work.status} /><button className="topology-node topology-branch" onClick={onIssue}><GitBranch /><span><small>{work.issue.executionMode === "read_only" ? "只读查询" : "ISSUE 分支"}</small><strong>{work.issue.title}</strong><code>{work.issue.branch ?? "等待分支"}</code></span></button><TopologyLink status={deleted ? "" : work.status} /><div className="topology-node topology-directory" title={work.workspace.path ?? directoryLabel}><TerminalSquare /><span><small>{directoryLabel}</small><strong>{pathLabel}</strong><code>{work.workspace.kind === "pending" ? "Task 尚未确定工作目录" : work.workspace.kind === "worktree" ? "独立并发目录" : "共享仓库根目录"}</code></span>{work.workspace.path && <button className="topology-copy" aria-label={`复制 ${work.agent.name} 的工作目录`} onClick={onCopy}><Copy /></button>}</div></article>;
}

function TopologyLink({ status }: { status: string }) { return <svg className={`topology-link ${status}`} viewBox="0 0 48 16" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="8" x2="48" y2="8" /><circle cx="5" cy="8" r="2" /></svg>; }

type LifecycleResource = "projects" | "issues" | "tasks";
type LifecycleRecord = { id: string; deletedAt: string | null; deletedByType: string | null };
function RecordLifecycleActions({ resource, record, label, managed = false, onDone }: { resource: LifecycleResource; record: LifecycleRecord; label: string; managed?: boolean; onDone: () => void }) {
  const { notify } = useApp(); const client = useQueryClient(); const [action, setAction] = useState<"delete" | "restore" | "permanent" | null>(null); const [confirmation, setConfirmation] = useState(""); const [discardDirty, setDiscardDirty] = useState(false); const [deleteRepository, setDeleteRepository] = useState(false);
  const singular = resource === "projects" ? "project" : resource === "issues" ? "issue" : "task";
  const rootDeleted = record.deletedAt && record.deletedByType === singular;
  const execute = useMutation({ mutationFn: async () => {
    if (action === "delete") return api(`/${resource}/${record.id}`, { method: "DELETE" });
    if (action === "restore") return api(`/${resource}/${record.id}/restore`, { method: "POST" });
    return api<PermanentDeleteResult>(`/${resource}/${record.id}/permanent`, { method: "DELETE", body: JSON.stringify({ discardDirtyWorktrees: discardDirty, deleteRepository }) });
  }, onSuccess: () => { client.invalidateQueries(); notify(action === "delete" ? "已移入已删除列表" : action === "restore" ? "记录已恢复" : "记录已彻底删除"); setAction(null); onDone(); }, onError: (error: Error) => notify(error.message, "error") });
  if (record.deletedAt && !rootDeleted) return <span className="cascade-delete-note">随{record.deletedByType === "project" ? "项目" : " Issue"}删除</span>;
  return <><div className="record-actions">{!record.deletedAt ? <button className="button danger small" onClick={() => setAction("delete")}><Trash2 />删除</button> : <><button className="button secondary small" onClick={() => setAction("restore")}><RotateCcw />恢复</button><button className="button danger small" onClick={() => setAction("permanent")}><Trash2 />彻底删除</button></>}</div><Modal open={Boolean(action)} onOpenChange={(open) => { if (!open) { setAction(null); setConfirmation(""); setDiscardDirty(false); setDeleteRepository(false); } }} title={action === "delete" ? `删除 ${label}` : action === "restore" ? `恢复 ${label}` : `彻底删除 ${label}`} description={action === "permanent" ? "此操作不可撤销；Git 提交不会因删除 Task 而回滚。" : action === "delete" ? "这是软删除，历史与 Git 数据会保留。" : "同一删除批次中的下级记录会一并恢复。"}><div className={`delete-confirm ${action === "restore" ? "restore-confirm" : ""}`}><div>{action === "restore" ? <RotateCcw /> : <AlertTriangle />}</div><p>{action === "delete" ? "若存在排队或执行中的 Task，操作会被阻止。删除父级会级联隐藏当前下级记录。" : action === "restore" ? "恢复后记录会重新出现在当前列表中。" : "Issue/Project 的 worktree 将被清理；未合并分支会保留。worktree 有未提交内容时需要明确允许丢弃。"}</p></div>{action === "permanent" && resource !== "tasks" && <label className="checkbox-row"><input type="checkbox" checked={discardDirty} onChange={(event) => setDiscardDirty(event.target.checked)} />允许丢弃 worktree 中未提交的改动</label>}{action === "permanent" && resource === "projects" && managed && <label className="checkbox-row danger"><input type="checkbox" checked={deleteRepository} onChange={(event) => setDeleteRepository(event.target.checked)} />同时删除 ~/.agentforge/workspaces 中的仓库文件</label>}{action === "permanent" && <label className="confirm-name"><span>输入 <strong>{label}</strong> 确认</span><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>}<div className="modal-actions"><button className="button secondary" onClick={() => setAction(null)}>取消</button><button className={action === "restore" ? "button primary" : "button danger"} disabled={execute.isPending || (action === "permanent" && confirmation !== label)} onClick={() => execute.mutate()}>{execute.isPending ? "处理中…" : action === "delete" ? "确认删除" : action === "restore" ? "确认恢复" : "永久删除"}</button></div></Modal></>;
}

function AgentDialog({ open, onOpenChange, agent }: { open: boolean; onOpenChange: (open: boolean) => void; agent: Agent | null }) {
  const { workspaceId, notify } = useApp(); const client = useQueryClient(); const [name, setName] = useState(""); const [provider, setProvider] = useState<Agent["provider"]>("codex"); const [model, setModel] = useState(""); const [instructions, setInstructions] = useState(""); const [taskAffinity, setTaskAffinity] = useState("");
  const models = useQuery({ queryKey: ["provider-models", provider], queryFn: () => api<ProviderModelOption[]>(`/providers/${provider}/models`), enabled: open });
  useEffect(() => { setName(agent?.name ?? ""); setProvider(agent?.provider ?? "codex"); setModel(agent?.model ?? ""); setInstructions(agent?.instructions ?? ""); setTaskAffinity(agent?.taskAffinity ?? ""); }, [agent, open]);
  useEffect(() => { if (!open || !models.data) return; setModel((current) => models.data.some((option) => option.id === current) ? current : models.data[0]?.id ?? ""); }, [models.data, open]);
  const save = useMutation({ mutationFn: () => { const body = { name, provider, model, instructions, taskAffinity, ...(!agent ? { workspaceId } : {}) }; return api(agent ? `/agents/${agent.id}` : "/agents", { method: agent ? "PATCH" : "POST", body: JSON.stringify(body) }); }, onSuccess: () => { client.invalidateQueries(); notify(agent ? "Agent 已更新" : "Agent 已创建"); onOpenChange(false); }, onError: (error: Error) => notify(error.message, "error") });
  const selectedModel = models.data?.find((option) => option.id === model);
  return <Modal open={open} onOpenChange={onOpenChange} title={agent ? "编辑 Agent" : "新建 Agent"} description={`配置 Agent 使用的 CLI、模型和长期工作说明；上下文窗口自动使用最大值，${provider === "codex" ? "Codex 默认使用 YOLO 模式" : "Claude Code 默认使用 bypassPermissions 模式"}。`}><form className="form-grid" onSubmit={(event) => { event.preventDefault(); if (model) save.mutate(); }}><Field label="名称"><input required value={name} onChange={(event) => setName(event.target.value)} placeholder="builder" /></Field><Field label="Provider"><select value={provider} onChange={(event) => { setProvider(event.target.value as Agent["provider"]); setModel(""); }}><option value="codex">Codex</option><option value="claude">Claude Code</option></select></Field><Field label={provider === "codex" ? "Codex 模型" : "Claude 配置"} wide><select required value={model} disabled={models.isLoading || !models.data?.length} onChange={(event) => setModel(event.target.value)}><option value="">{models.isLoading ? "正在发现可用选项…" : models.data?.length ? "请选择" : "没有发现可用选项"}</option>{models.data?.map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}</select>{models.isError && <small className="field-error">模型发现失败：{(models.error as Error).message}</small>}{selectedModel?.description && <small className="field-hint">使用配置：{selectedModel.description}</small>}</Field><Field label="任务偏好" wide><input value={taskAffinity} onChange={(event) => setTaskAffinity(event.target.value)} placeholder="frontend, refactor, testing" /></Field><Field label="工作说明" wide><textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="描述编码规范、职责边界和工作方式…" /></Field><FormActions onCancel={() => onOpenChange(false)} pending={save.isPending} disabled={!model || models.isLoading} /></form></Modal>;
}

function Modal({ open, onOpenChange, title, description, children, wide = false }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode; wide?: boolean }) { return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className={`dialog-content ${wide ? "wide" : ""}`}><div className="dialog-header"><div><Dialog.Title>{title}</Dialog.Title>{description && <Dialog.Description>{description}</Dialog.Description>}</div><Dialog.Close className="icon-button" aria-label={`关闭${title}`}><X /></Dialog.Close></div>{children}</Dialog.Content></Dialog.Portal></Dialog.Root>; }
function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) { return <label className={`field ${wide ? "wide" : ""}`}><span>{label}</span>{children}</label>; }
function FormActions({ onCancel, pending, disabled = false }: { onCancel: () => void; pending: boolean; disabled?: boolean }) { return <div className="form-actions"><button type="button" className="button secondary" onClick={onCancel}>取消</button><button className="button primary" disabled={pending || disabled}>{pending ? "保存中…" : "保存"}</button></div>; }
function Priority({ priority }: { priority: IssuePriority }) { return <span className={`priority ${priority}`}><span />{priorityLabels[priority]}</span>; }
function StatusPill({ status, label }: { status: string; label: string }) { return <span className={`status-pill ${status}`}><span className={`status-dot ${status}`} />{label}</span>; }
function PanelTitle({ title, subtitle, icon }: { title: string; subtitle: string; icon: ReactNode }) { return <div className="panel-title"><div className="panel-title-icon">{icon}</div><div><h2>{title}</h2><span>{subtitle}</span></div></div>; }
function Empty({ text, compact = false }: { text: string; compact?: boolean }) { return <div className={`empty ${compact ? "compact" : ""}`}><div><Inbox /></div><p>{text}</p></div>; }
function PageLoading() { return <div className="loading"><span /><span /><span /></div>; }

function shortId(id: string): string { return `AF-${id.replaceAll("-", "").slice(0, 5).toUpperCase()}`; }
function initials(name: string): string { return name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase(); }
function relativeTime(value: string): string { const time = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`).getTime(); const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000)); if (seconds < 60) return "刚刚"; if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`; if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`; if (seconds < 604800) return `${Math.floor(seconds / 86400)} 天前`; return new Date(time).toLocaleDateString("zh-CN"); }
function elapsedTime(value: string): string { const started = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`).getTime(); const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000)); if (seconds < 60) return `${seconds} 秒`; if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`; return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分钟`; }
function runDuration(run: ExecutionRunSummary): string { const start = run.startedAt ?? run.dispatchedAt ?? run.createdAt; const end = run.completedAt; if (!end) return ["queued", "dispatched", "running"].includes(run.status) ? `已持续 ${elapsedTime(start)}` : "未记录结束时间"; const startMs = new Date(start.includes("T") ? start : `${start.replace(" ", "T")}Z`).getTime(); const endMs = new Date(end.includes("T") ? end : `${end.replace(" ", "T")}Z`).getTime(); const seconds = Math.max(0, Math.floor((endMs - startMs) / 1000)); return seconds < 60 ? `${seconds} 秒` : seconds < 3600 ? `${Math.floor(seconds / 60)} 分钟 ${seconds % 60} 秒` : `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分钟`; }
function activityText(action: string): string { const labels: Record<string, string> = { "issue.created": "创建了 Issue", "issue.updated": "更新了 Issue", "issue.progress_synced": "执行进度已自动同步", "issue.accepted": "验收通过并正式交付", "issue.rejected": "驳回验收并重新执行", "comment.created": "添加了评论", "agent.created": "创建了 Agent", "agent.updated": "更新了 Agent", "agent.restored": "恢复了 Agent", "project.created": "创建了项目", "project.updated": "更新了项目", "project.progress_synced": "项目进度已自动同步", "task.completed": "完成了 Task", "task.failed": "Task 执行失败", "task.cancelled": "取消了 Task", "task.retried": "重新执行 Task" }; return labels[action] ?? action.replaceAll(".", " · "); }
function formatPayload(payload: unknown): string { if (typeof payload === "string") return payload; return JSON.stringify(payload, null, 2); }
function payloadObject(payload: unknown): Record<string, any> { return payload && typeof payload === "object" ? payload as Record<string, any> : {}; }
function payloadText(payload: Record<string, any>, key: string): string { const value = payload[key]; return typeof value === "string" ? value : formatPayload(value ?? payload); }
function formatTokens(value: number): string { if (!value) return "0"; if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`; if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`; return String(value); }
function shortSession(value: string): string { return value.length > 14 ? `${value.slice(0, 7)}…${value.slice(-5)}` : value; }
function shortHash(value: string | null): string { return value ? value.slice(0, 8) : "—"; }
function compactWorkPath(path: string | null, sourcePath: string | null): string {
  if (!path) return "待分配";
  if (sourcePath && path === sourcePath) return "./";
  if (sourcePath && path.startsWith(`${sourcePath}/`)) return `./${path.slice(sourcePath.length + 1)}`;
  const parts = path.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : path;
}
function lines(value: string): string[] { return value.split(/\r?\n/).map((item) => item.trim().replace(/^[-*]\s*/, "")).filter(Boolean); }
