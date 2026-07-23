import { describe, expect, it } from "vitest";
import { claudeProvider, codexProvider } from "./index.js";

describe("provider adapters", () => {
  it("parses Claude message and completion", () => {
    const message = claudeProvider.parseLine(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "hello" }] } }));
    expect(message[0]).toMatchObject({ type: "message_chunk", payload: { text: "hello" } });
    const result = claudeProvider.parseLine(JSON.stringify({ type: "result", session_id: "s1", usage: { input_tokens: 2, output_tokens: 3 } }));
    expect(result.map((event) => event.type)).toEqual(["usage_update", "completed"]);
  });

  it("normalizes Claude tool results emitted as user messages", () => {
    const events = claudeProvider.parseLine(JSON.stringify({ type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "call-1", content: "done" },
      { type: "tool_result", tool_use_id: "call-2", content: "permission denied", is_error: true },
    ] } }));
    expect(events).toEqual([
      { type: "tool_call_update", payload: { tool_call_id: "call-1", status: "completed", output: "done" } },
      { type: "tool_call_update", payload: { tool_call_id: "call-2", status: "failed", output: "permission denied" } },
    ]);
  });

  it("ignores unknown provider events", () => {
    expect(claudeProvider.parseLine(JSON.stringify({ type: "system", subtype: "thinking_tokens" }))).toEqual([]);
    expect(codexProvider.parseLine(JSON.stringify({ type: "item.completed", item: { id: "i2", type: "file_change" } }))).toEqual([]);
  });

  it("parses Codex exec json events", () => {
    const events = codexProvider.parseLine(JSON.stringify({ type: "item.completed", item: { id: "i1", type: "agent_message", text: "done" } }));
    expect(events[0]).toMatchObject({ type: "message_chunk", payload: { text: "done" } });
    expect(codexProvider.parseLine(JSON.stringify({ type: "item.completed", item: { id: "cmd", type: "command_execution", command: "pnpm test", exit_code: 1, aggregated_output: "failed" } }))[0]).toMatchObject({ type: "tool_call_update", payload: { tool_call_id: "cmd", status: "failed" } });
  });

  it("normalizes Codex MCP browser calls for acceptance evidence", () => {
    expect(codexProvider.parseLine(JSON.stringify({ type: "item.started", item: { id: "web-1", type: "mcp_tool_call", server: "browser", tool: "navigate", arguments: { url: "http://127.0.0.1" } } }))[0]).toMatchObject({ type: "tool_call", payload: { tool_call_id: "web-1", title: "navigate", kind: "browser", status: "started" } });
    expect(codexProvider.parseLine(JSON.stringify({ type: "item.completed", item: { id: "web-1", type: "mcp_tool_call", server: "browser", tool: "navigate", result: { ok: true } } }))[0]).toMatchObject({ type: "tool_call_update", payload: { tool_call_id: "web-1", status: "completed", output: { ok: true } } });
  });

  it("builds executable commands", () => {
    expect(claudeProvider.buildCommand({ prompt: "x", workDir: "/tmp", model: "sonnet" }).command).toBe("claude");
    const claudeSettings = claudeProvider.buildCommand({ prompt: "x", workDir: "/tmp", settingsPath: "/models/vendor.json", test: true });
    expect(claudeSettings.args).toContain("/models/vendor.json");
    expect(claudeSettings.args).not.toContain("--model");
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp" }).args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", sessionId: "s1" }).args.slice(0, 3)).toEqual(["exec", "resume", "--json"]);
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", test: true }).args).toContain("--ephemeral");
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", permissionMode: "yolo" }).args).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", permissionMode: "yolo" }).args).not.toContain("--sandbox");
    expect(codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", sessionId: "s1", permissionMode: "yolo" }).args).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(claudeProvider.buildCommand({ prompt: "x", workDir: "/tmp", permissionMode: "bypassPermissions" }).args).toEqual(expect.arrayContaining(["--permission-mode", "bypassPermissions"]));
    const readOnlyCodex = codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", permissionMode: "yolo", readOnly: true });
    expect(readOnlyCodex.args).toEqual(expect.arrayContaining(["--sandbox", "read-only"]));
    expect(readOnlyCodex.args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    const resumedReadOnlyCodex = codexProvider.buildCommand({ prompt: "x", workDir: "/tmp", sessionId: "s1", permissionMode: "yolo", readOnly: true });
    expect(resumedReadOnlyCodex.args).toEqual(expect.arrayContaining(["-c", 'sandbox_mode="read-only"']));
    expect(resumedReadOnlyCodex.args).not.toContain("--sandbox");
    const readOnlyClaude = claudeProvider.buildCommand({ prompt: "x", workDir: "/tmp", permissionMode: "bypassPermissions", readOnly: true });
    expect(readOnlyClaude.args).toEqual(expect.arrayContaining(["--permission-mode", "plan"]));
    expect(readOnlyClaude.args).not.toContain("bypassPermissions");
  });
});
