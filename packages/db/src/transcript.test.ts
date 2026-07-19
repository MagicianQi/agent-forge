import { describe, expect, it } from "vitest";
import type { Task, TaskEvent } from "@agentforge/shared";
import { buildAgentTranscript } from "./transcript.js";

const task = { id: "task-1", status: "completed" } as Task;
const event = (id: string, eventType: string, payload: unknown, taskId = task.id): TaskEvent => ({ id, taskId, eventType, payload, createdAt: `2026-07-19T00:00:${id.padStart(2, "0")}Z` });

describe("agent transcript", () => {
  it("coalesces streamed messages and thinking while removing duplicate final text", () => {
    const transcript = buildAgentTranscript([task], [
      event("1", "user_message", { text: "请处理" }),
      event("2", "message_chunk", { text: "处理", message_id: "m1" }),
      event("3", "message_chunk", { text: "完成", message_id: "m1" }),
      event("4", "message_chunk", { text: "处理完成", message_id: "m1" }),
      event("5", "thinking", { text: "先检查" }),
      event("6", "thinking", { text: "，再修改" }),
    ]);
    expect(transcript).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "message", role: "user", text: "请处理" }),
      expect.objectContaining({ type: "message", role: "agent", text: "处理完成" }),
      expect.objectContaining({ type: "thinking", text: "先检查，再修改" }),
    ]));
    expect(transcript.filter((item) => item.type === "message")).toHaveLength(2);
  });

  it("pairs tools, recovers legacy Claude results, and avoids duplicate canonical results", () => {
    const rawResult = event("3", "raw_provider_event", { provider: "claude", raw: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: "legacy output" }] } } });
    const recovered = buildAgentTranscript([task], [event("1", "tool_call", { tool_call_id: "call-1", title: "Bash", kind: "Bash", input: { command: "pwd" } }), rawResult]);
    expect(recovered).toEqual([expect.objectContaining({ type: "tool", toolCallId: "call-1", status: "completed", summary: "pwd", output: "legacy output" })]);

    const canonical = buildAgentTranscript([task], [
      event("1", "tool_call", { tool_call_id: "call-1", title: "Bash", input: { command: "pwd" } }),
      rawResult,
      event("4", "tool_call_update", { tool_call_id: "call-1", status: "completed", output: "canonical output" }),
    ]);
    expect(canonical).toEqual([expect.objectContaining({ type: "tool", output: "canonical output" })]);
  });

  it("keeps task order and represents failed orphan tool results", () => {
    const failedTask = { ...task, id: "task-2", status: "failed" } as Task;
    const transcript = buildAgentTranscript([task, failedTask], [
      event("1", "task_lifecycle", { status: "completed" }),
      event("2", "tool_call_update", { tool_call_id: "orphan", status: "failed", output: "denied" }, failedTask.id),
      event("3", "task_lifecycle", { status: "failed" }, failedTask.id),
    ]);
    expect(transcript.map((item) => item.type)).toEqual(["task_boundary", "tool", "task_boundary"]);
    expect(transcript[1]).toMatchObject({ type: "tool", status: "failed", output: "denied" });
  });
});
