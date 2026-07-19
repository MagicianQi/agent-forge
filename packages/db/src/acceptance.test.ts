import { describe, expect, it } from "vitest";
import type { Task } from "@agentforge/shared";
import { buildIssueAcceptance, normalizeAcceptanceCriteria } from "./acceptance.js";

function task(): Task {
  return {
    id: "task-1", agentId: "agent-1", issueId: "issue-1", status: "completed", priority: 0, triggerCommentId: null,
    sessionId: null, workDir: "/project", gitHeadBefore: "aaa", gitHeadAfter: "bbb", dispatchedAt: null, startedAt: null,
    completedAt: "2026-07-19 10:00:00", error: null, result: null, createdAt: "2026-07-19 09:00:00", deletedAt: null, deletedByType: null,
    events: [
      { id: "e1", taskId: "task-1", eventType: "tool_call", payload: { tool_call_id: "cmd", title: "pnpm test", kind: "execute", input: { command: "pnpm test" } }, createdAt: "2026-07-19 09:01:00" },
      { id: "e2", taskId: "task-1", eventType: "tool_call_update", payload: { tool_call_id: "cmd", status: "completed", output: "42 passed" }, createdAt: "2026-07-19 09:02:00" },
      { id: "e3", taskId: "task-1", eventType: "tool_call", payload: { tool_call_id: "web", title: "browser navigate", kind: "browser", input: { url: "http://127.0.0.1" } }, createdAt: "2026-07-19 09:03:00" },
      { id: "e4", taskId: "task-1", eventType: "tool_call_update", payload: { tool_call_id: "web", status: "failed", output: "console error" }, createdAt: "2026-07-19 09:04:00" },
      { id: "e5", taskId: "task-1", eventType: "message_chunk", payload: { text: "功能已经完成。" }, createdAt: "2026-07-19 09:05:00" },
    ],
    gitCommits: [{ id: "commit-1", taskId: "task-1", commitSha: "bbbbbbb", ordinal: 0, subject: "Deliver", authorName: "AgentForge", authoredAt: null, systemGenerated: true, createdAt: "2026-07-19 09:06:00" }],
  };
}

describe("acceptance evidence", () => {
  it("normalizes legacy strings and supported typed criteria", () => {
    expect(normalizeAcceptanceCriteria(["旧标准", { text: "测试通过", type: "automated" }, { text: "未知类型", type: "api" }])).toEqual([
      { text: "旧标准", type: "functional" },
      { text: "测试通过", type: "automated" },
      { text: "未知类型", type: "functional" },
    ]);
  });

  it("extracts captured commands, browser failures, Git proof and Agent-reported claims", () => {
    const detail = buildIssueAcceptance("issue-1", [
      { text: "测试通过", type: "automated" },
      { text: "页面正常", type: "browser" },
      { text: "功能完成", type: "functional" },
    ], task());
    expect(detail.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "tool:cmd", kind: "command", source: "system_captured", status: "passed", summary: "42 passed" }),
      expect.objectContaining({ id: "tool:web", kind: "browser", source: "system_captured", status: "failed" }),
      expect.objectContaining({ id: "commit:commit-1", kind: "git", status: "passed" }),
      expect.objectContaining({ kind: "agent", source: "agent_reported", status: "informational" }),
    ]));
    expect(detail.recommendations["测试通过"]).toContain("tool:cmd");
    expect(detail.recommendations["页面正常"]).toContain("tool:web");
    expect(detail.recommendations["功能完成"]).toEqual(["commit:commit-1"]);
    expect(Object.values(detail.recommendations).every((items) => items.length <= 1)).toBe(true);
    expect(detail.blockers).toContain("浏览器标准缺少真实浏览器工具记录");
  });

  it("reports a clear blocker when no completed Task exists", () => {
    expect(buildIssueAcceptance("issue-1", [{ text: "完成", type: "functional" }], null)).toMatchObject({ task: null, evidence: [], blockers: ["Issue 没有已完成的 Task"] });
  });
});
