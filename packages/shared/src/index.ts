import { Type, type Static } from "@sinclair/typebox";

export const ISSUE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled"] as const;
export const ISSUE_PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const;
export const AGENT_STATUSES = ["offline", "idle", "working", "blocked", "error"] as const;
export const TASK_STATUSES = ["queued", "dispatched", "running", "completed", "failed", "cancelled"] as const;
export const PROJECT_STATUSES = ["planned", "in_progress", "paused", "completed", "cancelled"] as const;
export const PROVIDERS = ["claude", "codex"] as const;
export const ACCEPTANCE_CRITERION_TYPES = ["functional", "automated", "browser", "manual"] as const;
export const MAX_AGENT_CONTEXT_WINDOW = 1_000_000;

export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];
export type AgentStatus = (typeof AGENT_STATUSES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type AgentProvider = (typeof PROVIDERS)[number];
export type ActorType = "member" | "agent" | "system";
export type AcceptanceCriterionType = (typeof ACCEPTANCE_CRITERION_TYPES)[number];

export interface AcceptanceCriterion {
  text: string;
  type: AcceptanceCriterionType;
}

export interface Workspace {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  workspaceId: string;
  title: string;
  description: string | null;
  sourcePath: string | null;
  repositoryMode: "managed" | "loaded" | null;
  baseBranch: string | null;
  gitReady: boolean;
  status: ProjectStatus;
  leadType: "member" | "agent" | null;
  leadId: string | null;
  createdAt: string;
  deletedAt: string | null;
  deletedByType: "project" | null;
  issueCount?: number;
  completedCount?: number;
}

export interface ProjectDetail {
  project: Project;
  issues: Issue[];
  statusCounts: Record<IssueStatus, number>;
  progressPercent: number;
  activeTaskCount: number;
}

export interface GitPreflight {
  sourcePath: string;
  suggestedTitle: string;
  isGit: boolean;
  initializationRequired: boolean;
  repositoryRoot: string | null;
  branch: string | null;
  head: string | null;
  clean: boolean;
  detached: boolean;
}

export interface GitOperation {
  id: string;
  projectId: string;
  issueId: string | null;
  taskId: string | null;
  kind: string;
  status: "running" | "succeeded" | "failed" | "interrupted";
  cwd: string;
  command: string[];
  stdout: string | null;
  stderr: string | null;
  headBefore: string | null;
  headAfter: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ProjectGitDetail {
  available: boolean;
  sourcePath: string | null;
  repositoryMode: "managed" | "loaded" | null;
  baseBranch: string | null;
  currentBranch: string | null;
  head: string | null;
  clean: boolean;
  issues: Array<{ id: string; title: string; branch: string | null; worktreePath: string | null; worktreeExists: boolean; mergedCommit: string | null }>;
  operations: GitOperation[];
  totalOperations: number;
  hasMore: boolean;
}

export interface PermanentDeleteResult {
  id: string;
  permanentlyDeleted: true;
  removedWorktreeCount: number;
  repositoryDeleted?: boolean;
  preservedBranches?: string[];
}

export interface Agent {
  id: string;
  workspaceId: string;
  name: string;
  provider: AgentProvider;
  model: string;
  contextWindow: number;
  instructions: string | null;
  taskAffinity: string | null;
  status: AgentStatus;
  runtimeConfig: Record<string, unknown>;
  createdAt: string;
  deletedAt: string | null;
  quota?: { planType: string; quotaUsed: number; quotaLimit: number | null };
  activeTaskCount?: number;
}

export interface AgentHistoryStats {
  totalSessions: number;
  totalTasks: number;
  successfulTasks: number;
  greetingCount: number;
  successfulGreetings: number;
  successRate: number;
  toolCallCount: number;
}

export type AgentSessionKind = "task" | "greeting";

export interface AgentSessionSummary {
  kind: AgentSessionKind;
  sessionKey: string;
  sessionId: string | null;
  issueId: string;
  issueTitle: string;
  status: TaskStatus;
  taskCount: number;
  eventCount: number;
  toolCallCount: number;
  totalTokens: number;
  startedAt: string;
  updatedAt: string;
}

export interface AgentSessionsPage {
  items: AgentSessionSummary[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  stats: AgentHistoryStats;
}

export interface AgentSessionDetail {
  kind: AgentSessionKind;
  sessionKey: string;
  sessionId: string | null;
  tasks: Task[];
  transcript: AgentTranscriptItem[];
  eventCount: number;
  rawEventCount: number;
}

export type AgentTranscriptItem =
  | { id: string; type: "message"; taskId: string; role: "user" | "agent"; text: string; createdAt: string; updatedAt: string }
  | { id: string; type: "thinking"; taskId: string; text: string; createdAt: string; updatedAt: string }
  | { id: string; type: "tool"; taskId: string; toolCallId: string; name: string; kind: string; status: "started" | "completed" | "failed"; summary: string | null; input: unknown; output: unknown; createdAt: string; updatedAt: string }
  | { id: string; type: "task_boundary"; taskId: string; status: TaskStatus; createdAt: string }
  | { id: string; type: "usage"; taskId: string; inputTokens: number; outputTokens: number; totalTokens: number; createdAt: string }
  | { id: string; type: "delivery"; taskId: string; evidence: DeliveryEvidence; createdAt: string }
  | { id: string; type: "error"; taskId: string; source: "error" | "stderr" | "delivery_evidence_error"; message: string; createdAt: string }
  | { id: string; type: "greeting_result"; taskId: string; ok: boolean; durationMs: number; createdAt: string };

export interface AgentSessionEventsPage {
  items: TaskEvent[];
  eventTypes: string[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ProviderModelOption {
  id: string;
  label: string;
  description: string | null;
}

export interface AgentTestResult {
  ok: boolean;
  message: string | null;
  error: string | null;
  durationMs: number;
}

export interface AgentPermanentDeleteResult {
  id: string;
  permanentlyDeleted: true;
  removedWorkDirCount: number;
}

export interface Issue {
  id: string;
  workspaceId: string;
  projectId: string | null;
  title: string;
  description: string | null;
  status: IssueStatus;
  priority: IssuePriority;
  assigneeType: "member" | "agent" | null;
  assigneeId: string | null;
  creatorType: ActorType;
  creatorId: string;
  parentIssueId: string | null;
  position: number;
  dueDate: string | null;
  acceptanceCriteria: AcceptanceCriterion[];
  gitBranch: string | null;
  gitWorktreePath: string | null;
  gitBaseCommit: string | null;
  gitMergedCommit: string | null;
  gitMergedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedByType: "project" | "issue" | null;
  assigneeName?: string | null;
  projectTitle?: string | null;
}

export interface Comment {
  id: string;
  issueId: string;
  authorType: ActorType;
  authorId: string;
  content: string;
  type: "comment" | "status_change" | "progress_update" | "system";
  parentId: string | null;
  createdAt: string;
  authorName?: string;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  eventType: string;
  payload: unknown;
  createdAt: string;
}

export interface DeliveryFileChange {
  path: string;
  previousPath: string | null;
  change: "added" | "modified" | "deleted" | "renamed" | "reverted" | "committed";
  beforeStatus: string | null;
  afterStatus: string | null;
}

export interface DeliveryEvidence {
  kind: "git" | "filesystem";
  workDir: string;
  repositoryRoot: string | null;
  branchBefore: string | null;
  branchAfter: string | null;
  headBefore: string | null;
  headAfter: string | null;
  dirtyBefore: boolean;
  dirtyAfter: boolean;
  truncated: boolean;
  files: DeliveryFileChange[];
  workingTreeBefore: Array<{ path: string; status: string }>;
  workingTreeAfter: Array<{ path: string; status: string }>;
}

export interface Task {
  id: string;
  agentId: string;
  issueId: string;
  status: TaskStatus;
  priority: number;
  triggerCommentId: string | null;
  sessionId: string | null;
  workDir: string | null;
  gitHeadBefore: string | null;
  gitHeadAfter: string | null;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
  result: unknown;
  createdAt: string;
  deletedAt: string | null;
  deletedByType: "project" | "issue" | "task" | null;
  agentName?: string;
  agentDeletedAt?: string | null;
  issueTitle?: string;
  events?: TaskEvent[];
  gitCommits?: TaskGitCommit[];
}

export interface TaskGitCommit {
  id: string;
  taskId: string;
  commitSha: string;
  ordinal: number;
  subject: string;
  authorName: string | null;
  authoredAt: string | null;
  systemGenerated: boolean;
  createdAt: string;
}

export interface Activity {
  id: string;
  workspaceId: string;
  issueId: string | null;
  actorType: ActorType;
  actorId: string;
  action: string;
  metadata: unknown;
  createdAt: string;
  actorName?: string;
  issueTitle?: string | null;
}

export interface Overview {
  counts: { openIssues: number; runningTasks: number; activeAgents: number; projects: number };
  issueStatusCounts: Record<IssueStatus, number>;
  recentActivity: Activity[];
  recentTasks: Task[];
}

export interface IssueDetail {
  issue: Issue;
  comments: Comment[];
  tasks: Task[];
  activity: Activity[];
  reviews: IssueReview[];
}

export interface IssueReviewResult {
  issue: Issue;
  comment: Comment;
  task: Task | null;
  review: IssueReview;
}

export interface IssueReview {
  id: string;
  issueId: string;
  taskId: string | null;
  retryTaskId: string | null;
  decision: "accepted" | "rejected";
  criteria: string[];
  evidence: AcceptanceReviewSnapshot | null;
  note: string | null;
  actorType: "member" | "system";
  actorId: string;
  createdAt: string;
}

export type AcceptanceEvidenceKind = "command" | "browser" | "git" | "agent";
export interface AcceptanceEvidence {
  id: string;
  taskId: string;
  kind: AcceptanceEvidenceKind;
  source: "system_captured" | "agent_reported";
  status: "passed" | "failed" | "informational";
  title: string;
  summary: string;
  detail: unknown;
  createdAt: string;
}

export interface AcceptanceCriterionResult {
  criterion: AcceptanceCriterion;
  passed: boolean;
  evidenceIds: string[];
  note: string;
}

export interface AcceptanceReviewSnapshot {
  taskId: string;
  results: AcceptanceCriterionResult[];
  evidence: AcceptanceEvidence[];
}

export interface IssueAcceptanceDetail {
  issueId: string;
  task: Task | null;
  criteria: AcceptanceCriterion[];
  evidence: AcceptanceEvidence[];
  recommendations: Record<string, string[]>;
  blockers: string[];
}

export interface ApiErrorShape {
  error: { code: string; message: string; details?: unknown };
}

const NullableString = Type.Union([Type.String(), Type.Null()]);
export const WorkspaceQuerySchema = Type.Object({ workspaceId: Type.Optional(Type.String({ minLength: 1 })) });
export const IssueParamsSchema = Type.Object({ id: Type.String({ minLength: 1 }) });
export const ProviderParamsSchema = Type.Object({ provider: Type.Union(PROVIDERS.map((value) => Type.Literal(value))) });
export const AgentSessionParamsSchema = Type.Object({ id: Type.String({ minLength: 1 }), sessionKey: Type.String({ minLength: 1 }) });
export const AgentSessionsQuerySchema = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })), offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })) });
export const AgentSessionEventsQuerySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
  eventType: Type.Optional(Type.String({ minLength: 1 })),
});
const AcceptanceCriterionSchema = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 1000 }),
  type: Type.Union(ACCEPTANCE_CRITERION_TYPES.map((value) => Type.Literal(value))),
});
const AcceptanceCriterionInputSchema = Type.Union([Type.String({ minLength: 1, maxLength: 1000 }), AcceptanceCriterionSchema]);

export const IssueCreateSchema = Type.Object({
  workspaceId: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1, maxLength: 240 }),
  description: Type.Optional(Type.String()),
  projectId: Type.Optional(NullableString),
  priority: Type.Optional(Type.Union(ISSUE_PRIORITIES.map((value) => Type.Literal(value)))),
  status: Type.Optional(Type.Union(ISSUE_STATUSES.map((value) => Type.Literal(value)))),
  assigneeId: Type.Optional(NullableString),
  dueDate: Type.Optional(NullableString),
  acceptanceCriteria: Type.Optional(Type.Array(AcceptanceCriterionInputSchema)),
});
export type IssueCreateInput = Static<typeof IssueCreateSchema>;

export const IssueUpdateSchema = Type.Partial(Type.Object({
  title: Type.String({ minLength: 1, maxLength: 240 }),
  description: NullableString,
  projectId: NullableString,
  priority: Type.Union(ISSUE_PRIORITIES.map((value) => Type.Literal(value))),
  status: Type.Union(ISSUE_STATUSES.map((value) => Type.Literal(value))),
  assigneeId: NullableString,
  dueDate: NullableString,
  acceptanceCriteria: Type.Array(AcceptanceCriterionInputSchema),
  position: Type.Number(),
}));
export type IssueUpdateInput = Static<typeof IssueUpdateSchema>;

export const IssueReorderSchema = Type.Object({
  workspaceId: Type.String(),
  updates: Type.Array(Type.Object({ id: Type.String(), status: Type.Union(ISSUE_STATUSES.map((value) => Type.Literal(value))), position: Type.Number() }), { minItems: 1 }),
});

export const AgentCreateSchema = Type.Object({
  workspaceId: Type.String(), name: Type.String({ minLength: 1 }),
  provider: Type.Union(PROVIDERS.map((value) => Type.Literal(value))),
  model: Type.String({ minLength: 1 }),
  instructions: Type.Optional(Type.String()), taskAffinity: Type.Optional(Type.String()),
});
export const AgentUpdateSchema = Type.Partial(Type.Omit(AgentCreateSchema, ["workspaceId"]));
export type AgentCreateInput = Static<typeof AgentCreateSchema>;
export type AgentUpdateInput = Static<typeof AgentUpdateSchema>;

export const ProjectCreateSchema = Type.Object({
  workspaceId: Type.String(),
  mode: Type.Optional(Type.Union([Type.Literal("create"), Type.Literal("load")])),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  description: Type.Optional(Type.String()),
  sourcePath: Type.Optional(NullableString),
  initializeNonGit: Type.Optional(Type.Boolean()),
});
export const ProjectUpdateSchema = Type.Partial(Type.Object({ title: Type.String({ minLength: 1 }), description: NullableString, sourcePath: NullableString, status: Type.Union(PROJECT_STATUSES.map((value) => Type.Literal(value))) }));
export type ProjectCreateInput = Static<typeof ProjectCreateSchema>;
export type ProjectUpdateInput = Static<typeof ProjectUpdateSchema>;

export const ProjectPreflightSchema = Type.Object({ sourcePath: Type.String({ minLength: 1 }) });
export const PermanentDeleteSchema = Type.Object({
  deleteRepository: Type.Optional(Type.Boolean()),
  discardDirtyWorktrees: Type.Optional(Type.Boolean()),
});
export const GitHistoryQuerySchema = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 30 })), offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })) });

export const CommentCreateSchema = Type.Object({ content: Type.String({ minLength: 1 }), authorType: Type.Optional(Type.Union([Type.Literal("member"), Type.Literal("system")])), authorId: Type.Optional(Type.String()) });
const AcceptanceCriterionResultSchema = Type.Object({
  criterion: AcceptanceCriterionSchema,
  passed: Type.Boolean(),
  evidenceIds: Type.Array(Type.String()),
  note: Type.String({ maxLength: 4000 }),
});
export const IssueAcceptSchema = Type.Object({
  note: Type.Optional(Type.String({ maxLength: 4000 })),
  criteria: Type.Optional(Type.Array(Type.String())),
  results: Type.Optional(Type.Array(AcceptanceCriterionResultSchema)),
});
export const IssueRejectSchema = Type.Object({
  feedback: Type.String({ minLength: 1, maxLength: 4000 }),
  failedCriteria: Type.Optional(Type.Array(Type.Object({ criterion: AcceptanceCriterionSchema, note: Type.String({ minLength: 1, maxLength: 4000 }) }))),
});
export const TaskRetrySchema = Type.Object({ priority: Type.Optional(Type.Integer()) });

export interface RealtimeEvent<T = unknown> { id: string; type: string; data: T; timestamp: string }
