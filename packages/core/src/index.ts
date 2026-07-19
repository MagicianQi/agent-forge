import type { AgentStatus, IssueStatus, TaskStatus } from "@agentforge/shared";

const agentTransitions: Record<AgentStatus, AgentStatus[]> = {
  offline: ["offline", "idle"],
  idle: ["idle", "working", "offline"],
  working: ["working", "idle", "error", "blocked"],
  blocked: ["blocked", "idle", "error"],
  error: ["error", "idle", "offline"],
};

const taskTransitions: Record<TaskStatus, TaskStatus[]> = {
  queued: ["queued", "dispatched", "cancelled"],
  dispatched: ["dispatched", "running", "failed", "cancelled"],
  running: ["running", "completed", "failed", "cancelled"],
  completed: ["completed"],
  failed: ["failed"],
  cancelled: ["cancelled"],
};

export function canTransitionAgent(from: AgentStatus, to: AgentStatus): boolean {
  return agentTransitions[from]?.includes(to) ?? false;
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return taskTransitions[from]?.includes(to) ?? false;
}

export function canTransitionIssue(from: IssueStatus, to: IssueStatus): boolean {
  return Boolean(from && to);
}

export type DispatchReason = "queued" | "deferred" | "target_unavailable" | "runtime_offline" | "quota_exhausted" | "internal_error";

export function dispatch(input: { agentStatus: AgentStatus; activeTasks: number; maxConcurrent: number; quotaExhausted: boolean }): DispatchReason {
  if (input.quotaExhausted) return "quota_exhausted";
  if (input.agentStatus === "offline") return "runtime_offline";
  if (input.agentStatus === "error" || input.agentStatus === "blocked") return "target_unavailable";
  if (input.agentStatus === "working" && input.maxConcurrent > 0 && input.activeTasks >= input.maxConcurrent) return "deferred";
  if (input.agentStatus === "idle" || input.agentStatus === "working") return "queued";
  return "internal_error";
}

export function isTaskTerminal(status: TaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function extractMentions(content: string): string[] {
  return [...new Set([...content.matchAll(/@(\w[\w-]*)/gu)].map((match) => match[1]!.toLocaleLowerCase()))];
}

export function isQuotaExhausted(planType: string, used: number, limit: number | null): boolean {
  return planType !== "unlimited" && limit !== null && used >= limit;
}
