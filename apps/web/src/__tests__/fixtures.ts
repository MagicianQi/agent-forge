import type {
  Workspace, Project, Agent, Issue, Task, Overview, IssueDetail, Comment, Activity,
  AcceptanceCriterion, IssueReview, ProjectDetail, ProjectGitDetail, ProjectActiveWork,
  AgentSessionSummary, AgentSessionsPage, AgentSessionDetail, AgentTranscriptItem,
  TaskEvent, DeliveryEvidence, AgentTestResult, ProviderModelOption, IssueAcceptanceDetail,
  AcceptanceEvidence, ChatMessage, ChatToolCall, MainAgentMessage, MainAgentToolCall,
} from "@agentforge/shared";

let counter = 0;
export function uid(prefix = "id"): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

export function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return { id: uid("ws"), name: "默认工作区", description: null, createdAt: "2026-07-21T08:00:00.000Z", ...overrides };
}

export function makeAcceptanceCriterion(overrides: Partial<AcceptanceCriterion> = {}): AcceptanceCriterion {
  return { text: "功能可以使用", type: "functional", ...overrides };
}

export function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: uid("agent"), workspaceId: uid("ws"), name: "builder", provider: "codex",
    model: "gpt-5.6-sol", contextWindow: 1_000_000, instructions: "编码规范",
    taskAffinity: null, status: "idle", runtimeConfig: {}, createdAt: "2026-07-21T08:00:00.000Z",
    deletedAt: null, quota: { planType: "unlimited", quotaUsed: 0, quotaLimit: null },
    activeTaskCount: 0, isPrimary: false, ...overrides,
  };
}

export function makeMainAgentToolCall(overrides: Partial<MainAgentToolCall> = {}): MainAgentToolCall {
  return { id: uid("main-tool"), messageId: uid("main-message"), name: "list_projects", arguments: {}, result: [], status: "completed", createdAt: "2026-07-21T08:00:00.000Z", completedAt: "2026-07-21T08:00:01.000Z", ...overrides };
}

export function makeMainAgentMessage(overrides: Partial<MainAgentMessage> = {}): MainAgentMessage {
  const agentId = overrides.agentId ?? uid("agent");
  return { id: uid("main-message"), workspaceId: uid("ws"), agentId, role: "assistant", content: "工作区已处理。", status: "completed", sessionId: "main-session", error: null, issueId: null, taskId: null, deliveryState: null, agent: { id: agentId, name: "主 Agent", isPrimary: true }, issue: null, createdAt: "2026-07-21T08:00:00.000Z", tools: [], ...overrides };
}

export function makeChatToolCall(overrides: Partial<ChatToolCall> = {}): ChatToolCall {
  return { id: uid("chat-tool"), messageId: uid("chat-message"), name: "list_projects", arguments: {}, result: [], status: "completed", createdAt: "2026-07-21T08:00:00.000Z", completedAt: "2026-07-21T08:00:01.000Z", ...overrides };
}

export function makeChatMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  const id = overrides.id ?? uid("chat-message");
  return {
    id, roomId: "lobby-room", sequence: 1, authorType: "agent", authorAgentId: "agent-1", authorName: "builder",
    content: "工作区已处理。", status: "completed", replyToId: null, rootMessageId: id, issueId: null, taskId: null, context: { projectId: null, issueId: null, taskId: null },
    metadata: {}, createdAt: "2026-07-21T08:00:00.000Z", updatedAt: "2026-07-21T08:00:00.000Z", mentions: [], tools: [], ...overrides,
  };
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: uid("project"), workspaceId: uid("ws"), title: "示例项目", description: "项目描述",
    sourcePath: "/tmp/repo", repositoryMode: "managed", baseBranch: "main", gitReady: true,
    status: "in_progress", leadType: null, leadId: null, createdAt: "2026-07-21T08:00:00.000Z",
    deletedAt: null, deletedByType: null, issueCount: 0, completedCount: 0, ...overrides,
  };
}

export function makeIssue(overrides: Partial<Issue> = {}): Issue {
  const id = overrides.id ?? uid("issue");
  return {
    id, workspaceId: uid("ws"), projectId: null, title: "实现 WebUI", description: "描述",
    status: "todo", priority: "medium", assigneeType: null, assigneeId: null,
    creatorType: "member", creatorId: uid("member"), parentIssueId: null, position: 0,
    dueDate: null, acceptanceCriteria: [], executionMode: "change", gitBranch: null,
    gitWorktreePath: null, gitBaseCommit: null, gitMergedCommit: null, gitMergedAt: null,
    createdAt: "2026-07-21T08:00:00.000Z", updatedAt: "2026-07-21T08:00:00.000Z",
    deletedAt: null, deletedByType: null, assigneeName: null, projectTitle: null, ...overrides,
  };
}

export function makeTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? uid("task");
  return {
    id, agentId: uid("agent"), issueId: uid("issue"), status: "queued", priority: 0,
    triggerCommentId: null, sessionId: null, workDir: null, gitHeadBefore: null,
    gitHeadAfter: null, dispatchedAt: null, startedAt: null, completedAt: null,
    error: null, result: null, createdAt: "2026-07-21T08:00:00.000Z", deletedAt: null,
    deletedByType: null as Task["deletedByType"], agentName: undefined, agentDeletedAt: undefined, issueTitle: undefined, ...overrides,
  };
}

export function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: uid("comment"), issueId: uid("issue"), authorType: "member", authorId: uid("member"),
    content: "评论内容", type: "comment", parentId: null, createdAt: "2026-07-21T08:00:00.000Z",
    authorName: "开发者", ...overrides,
  };
}

export function makeActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: uid("activity"), workspaceId: uid("ws"), issueId: null, actorType: "system",
    actorId: uid("system"), action: "issue.created", metadata: {},
    createdAt: "2026-07-21T08:00:00.000Z", actorName: undefined, issueTitle: null as string | null, ...overrides,
  };
}

export function makeOverview(overrides: Partial<Overview> = {}): Overview {
  return {
    counts: { openIssues: 0, runningTasks: 0, activeAgents: 0, projects: 0 },
    issueStatusCounts: { backlog: 0, todo: 0, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 },
    recentActivity: [], recentTasks: [], ...overrides,
  };
}

export function makeIssueDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  const issue = overrides.issue ?? makeIssue();
  return { issue, comments: [], tasks: [], activity: [], reviews: [], ...overrides };
}

export function makeIssueReview(overrides: Partial<IssueReview> = {}): IssueReview {
  return {
    id: uid("review"), issueId: uid("issue"), taskId: null, retryTaskId: null,
    decision: "accepted", criteria: [], evidence: null, note: null,
    actorType: "member", actorId: uid("member"), createdAt: "2026-07-21T08:00:00.000Z", ...overrides,
  };
}

export function makeProjectDetail(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  const project = overrides.project ?? makeProject();
  return {
    project, issues: [], statusCounts: { backlog: 0, todo: 0, in_progress: 0, in_review: 0, done: 0, blocked: 0, cancelled: 0 },
    progressPercent: 0, activeTaskCount: 0, ...overrides,
  };
}

export function makeProjectActiveWork(overrides: Partial<ProjectActiveWork> = {}): ProjectActiveWork {
  return {
    taskId: uid("task"), status: "running", createdAt: "2026-07-21T08:00:00.000Z",
    dispatchedAt: null, startedAt: null,
    agent: { id: uid("agent"), name: "builder", provider: "codex", model: "gpt-5.6-sol", status: "working" },
    issue: { id: uid("issue"), title: "实现 WebUI", executionMode: "change", branch: "main" },
    workspace: { kind: "project_root", path: "/tmp/repo" }, ...overrides,
  };
}

export function makeProjectGitDetail(overrides: Partial<ProjectGitDetail> = {}): ProjectGitDetail {
  return {
    available: true, sourcePath: "/tmp/repo", repositoryMode: "managed", baseBranch: "main",
    currentBranch: "main", head: "abc12345", clean: true, activeWork: [], issues: [],
    operations: [], totalOperations: 0, hasMore: false, ...overrides,
  };
}

export function makeAgentSessionSummary(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    kind: "task", sessionKey: "task-1", sessionId: "sess-1", issueId: uid("issue"),
    issueTitle: "实现 WebUI", status: "completed", taskCount: 1, eventCount: 5,
    toolCallCount: 3, totalTokens: 1000, startedAt: "2026-07-21T08:00:00.000Z",
    updatedAt: "2026-07-21T08:00:00.000Z", ...overrides,
  };
}

export function makeAgentSessionsPage(overrides: Partial<AgentSessionsPage> = {}): AgentSessionsPage {
  return {
    items: [], total: 0, limit: 20, offset: 0, hasMore: false,
    stats: { totalSessions: 0, totalTasks: 0, successfulTasks: 0, greetingCount: 0, successfulGreetings: 0, successRate: 0, toolCallCount: 0 },
    ...overrides,
  };
}

export function makeAgentTranscriptItem(overrides: Partial<AgentTranscriptItem> = {}): AgentTranscriptItem {
  return {
    id: uid("tr"), type: "message", taskId: uid("task"), role: "agent",
    text: "已完成工作", createdAt: "2026-07-21T08:00:00.000Z", updatedAt: "2026-07-21T08:00:00.000Z",
    ...overrides,
  } as AgentTranscriptItem;
}

export function makeAgentSessionDetail(overrides: Partial<AgentSessionDetail> = {}): AgentSessionDetail {
  return {
    kind: "task", sessionKey: "task-1", sessionId: "sess-1", tasks: [],
    transcript: [makeAgentTranscriptItem()], eventCount: 5, rawEventCount: 1, ...overrides,
  };
}

export function makeTaskEvent(overrides: Partial<TaskEvent> = {}): TaskEvent {
  return {
    id: uid("event"), taskId: uid("task"), eventType: "thinking",
    payload: { text: "思考中" }, createdAt: "2026-07-21T08:00:00.000Z", ...overrides,
  };
}

export function makeDeliveryEvidence(overrides: Partial<DeliveryEvidence> = {}): DeliveryEvidence {
  return {
    kind: "git", workDir: "/tmp/repo", repositoryRoot: "/tmp/repo", branchBefore: "main",
    branchAfter: "main", headBefore: "abc12345", headAfter: "def67890", dirtyBefore: false,
    dirtyAfter: false, truncated: false, files: [], workingTreeBefore: [], workingTreeAfter: [],
    ...overrides,
  };
}

export function makeAgentTestResult(overrides: Partial<AgentTestResult> = {}): AgentTestResult {
  return { ok: true, message: "Agent 已响应", error: null, durationMs: 120, ...overrides };
}

export function makeProviderModels(overrides: Partial<ProviderModelOption> = {}): ProviderModelOption[] {
  return [{ id: "gpt-5.6-sol", label: "GPT-5.6-Sol", description: null }, { id: "minimax", label: "minimax · MiniMax-M3", description: null }];
}

export function makeAcceptanceEvidence(overrides: Partial<AcceptanceEvidence> = {}): AcceptanceEvidence {
  return {
    id: uid("ev"), taskId: uid("task"), kind: "command", source: "system_captured",
    status: "passed", title: "pnpm test", summary: "42 passed", detail: {},
    createdAt: "2026-07-21T08:00:00.000Z", ...overrides,
  };
}

export function makeIssueAcceptanceDetail(overrides: Partial<IssueAcceptanceDetail> = {}): IssueAcceptanceDetail {
  return {
    issueId: uid("issue"), task: null, criteria: [], evidence: [],
    recommendations: {}, blockers: [], ...overrides,
  };
}
