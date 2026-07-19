import { describe, expect, it } from "vitest";
import { canTransitionAgent, canTransitionTask, dispatch, extractMentions, isQuotaExhausted } from "./index.js";

describe("core state machines", () => {
  it("keeps terminal tasks terminal", () => {
    expect(canTransitionTask("completed", "running")).toBe(false);
    expect(canTransitionTask("queued", "dispatched")).toBe(true);
  });

  it("applies dispatch precedence", () => {
    expect(dispatch({ agentStatus: "idle", activeTasks: 0, maxConcurrent: 1, quotaExhausted: true })).toBe("quota_exhausted");
    expect(dispatch({ agentStatus: "working", activeTasks: 1, maxConcurrent: 1, quotaExhausted: false })).toBe("deferred");
  });

  it("deduplicates mentions case-insensitively", () => {
    expect(extractMentions("请 @Builder 看看，再请 @builder 复核")).toEqual(["builder"]);
  });

  it("supports unlimited quota and agent transitions", () => {
    expect(isQuotaExhausted("unlimited", 999, null)).toBe(false);
    expect(canTransitionAgent("idle", "working")).toBe(true);
  });
});
