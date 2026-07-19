import type {
  AcceptanceCriterion, AcceptanceCriterionType, AcceptanceEvidence, AgentTranscriptItem, IssueAcceptanceDetail, Task,
} from "@agentforge/shared";
import { buildAgentTranscript } from "./transcript.js";

const criterionTypes = new Set<AcceptanceCriterionType>(["functional", "automated", "browser", "manual"]);

export function normalizeAcceptanceCriteria(value: unknown): AcceptanceCriterion[] {
  if (!Array.isArray(value)) return [];
  const result: AcceptanceCriterion[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) result.push({ text: item.trim(), type: "functional" });
    else if (item && typeof item === "object") {
      const candidate = item as { text?: unknown; type?: unknown };
      const text = typeof candidate.text === "string" ? candidate.text.trim() : "";
      if (!text) continue;
      const type = criterionTypes.has(candidate.type as AcceptanceCriterionType) ? candidate.type as AcceptanceCriterionType : "functional";
      result.push({ text, type });
    }
  }
  return result;
}

export function buildIssueAcceptance(issueId: string, criteria: AcceptanceCriterion[], task: Task | null): IssueAcceptanceDetail {
  if (!task) return { issueId, task: null, criteria, evidence: [], recommendations: recommendationMap(criteria, []), blockers: ["Issue 没有已完成的 Task"] };
  const transcript = buildAgentTranscript([task], task.events ?? []);
  const evidence = transcript.flatMap((item) => evidenceFromTranscript(item));
  for (const commit of task.gitCommits ?? []) evidence.push({
    id: `commit:${commit.id}`,
    taskId: task.id,
    kind: "git",
    source: "system_captured",
    status: "passed",
    title: `Git 提交 ${commit.commitSha.slice(0, 7)}`,
    summary: commit.subject,
    detail: commit,
    createdAt: commit.createdAt,
  });
  const recommendations = recommendationMap(criteria, evidence);
  const blockers: string[] = [];
  if (criteria.some((item) => item.type === "automated") && !evidence.some((item) => item.kind === "command" && item.status === "passed")) blockers.push("自动化测试标准缺少成功的命令证据");
  if (criteria.some((item) => item.type === "browser") && !evidence.some((item) => item.kind === "browser" && item.status === "passed")) blockers.push("浏览器标准缺少真实浏览器工具记录");
  return { issueId, task, criteria, evidence, recommendations, blockers };
}

function evidenceFromTranscript(item: AgentTranscriptItem): AcceptanceEvidence[] {
  if (item.type === "tool") {
    const browser = isBrowserTool(item);
    const command = isCommandTool(item);
    if (!browser && !command) return [];
    const status = item.status === "completed" ? "passed" : item.status === "failed" ? "failed" : "informational";
    return [{
      id: `tool:${item.toolCallId}`,
      taskId: item.taskId,
      kind: browser ? "browser" : "command",
      source: "system_captured",
      status,
      title: browser ? friendlyBrowserTitle(item.name) : item.summary || item.name,
      summary: evidenceSummary(item.output, status),
      detail: { name: item.name, input: item.input, output: item.output, status: item.status },
      createdAt: item.updatedAt,
    }];
  }
  if (item.type === "delivery") {
    const changed = item.evidence.files.length;
    return [{
      id: `delivery:${item.id}`,
      taskId: item.taskId,
      kind: "git",
      source: "system_captured",
      status: item.evidence.kind === "git" ? "passed" : "informational",
      title: item.evidence.kind === "git" ? "Git 交付证据" : "文件交付证据",
      summary: `${changed} 个文件变化 · ${item.evidence.dirtyAfter ? "工作树有未提交修改" : "工作树干净"}`,
      detail: item.evidence,
      createdAt: item.createdAt,
    }];
  }
  if (item.type === "message" && item.role === "agent") return [{
    id: `message:${item.id}`,
    taskId: item.taskId,
    kind: "agent",
    source: "agent_reported",
    status: "informational",
    title: "Agent 交付说明",
    summary: compact(item.text, 240),
    detail: item.text,
    createdAt: item.updatedAt,
  }];
  return [];
}

function recommendationMap(criteria: AcceptanceCriterion[], evidence: AcceptanceEvidence[]): Record<string, string[]> {
  return Object.fromEntries(criteria.map((criterion) => {
    const matching = evidence.filter((item) => {
      if (criterion.type === "automated") return item.kind === "command";
      if (criterion.type === "browser") return item.kind === "browser";
      if (criterion.type === "manual") return false;
      return ["git", "browser", "command", "agent"].includes(item.kind);
    });
    matching.sort((left, right) => evidenceRank(criterion.type, right) - evidenceRank(criterion.type, left) || right.createdAt.localeCompare(left.createdAt));
    return [criterion.text, matching.slice(0, 1).map((item) => item.id)];
  }));
}

function evidenceRank(type: AcceptanceCriterionType, evidence: AcceptanceEvidence): number {
  const status = evidence.status === "passed" ? 100 : evidence.status === "informational" ? 10 : 0;
  if (type === "automated") return status + (evidence.kind === "command" && /test|build|typecheck|lint|check/i.test(evidence.title) ? 20 : 0);
  if (type === "browser") return status;
  const kind = evidence.kind === "git" ? 40 : evidence.kind === "browser" ? 30 : evidence.kind === "command" ? 20 : 0;
  return status + kind + (evidence.source === "system_captured" ? 5 : 0);
}

function isBrowserTool(item: Extract<AgentTranscriptItem, { type: "tool" }>): boolean {
  const value = `${item.name} ${item.kind} ${item.summary ?? ""}`.toLowerCase();
  return ["browser", "playwright", "chrome", "screenshot", "navigate", "computer"].some((token) => value.includes(token));
}

function isCommandTool(item: Extract<AgentTranscriptItem, { type: "tool" }>): boolean {
  const value = `${item.name} ${item.kind}`.toLowerCase();
  return ["command", "execute", "exec", "shell", "bash", "terminal"].some((token) => value.includes(token));
}

function friendlyBrowserTitle(name: string): string { return name.trim() || "浏览器操作"; }
function compact(value: string, limit: number): string { return value.replace(/\s+/g, " ").trim().slice(0, limit); }
function evidenceSummary(output: unknown, status: AcceptanceEvidence["status"]): string {
  const text = typeof output === "string" ? output : output === null || output === undefined ? "" : JSON.stringify(output);
  return compact(text, 240) || (status === "passed" ? "工具执行成功" : status === "failed" ? "工具执行失败" : "工具尚未结束");
}
