import type { AgentProvider } from "@agentforge/shared";

export type ProviderEventType = "session" | "message_chunk" | "thinking" | "tool_call" | "tool_call_update" | "usage_update" | "plan" | "completed" | "error";
export interface ProviderEvent { type: ProviderEventType; payload: Record<string, unknown> }
export interface ExecuteContext {
  prompt: string;
  sessionId?: string | null;
  workDir: string;
  model?: string;
  settingsPath?: string;
  extraArgs?: string[];
  permissionMode?: "yolo" | "bypassPermissions";
  readOnly?: boolean;
  test?: boolean;
}
export interface ProviderAdapter {
  name: AgentProvider;
  buildCommand(context: ExecuteContext): { command: string; args: string[]; cwd: string };
  parseLine(line: string): ProviderEvent[];
}

function object(value: unknown): Record<string, any> { return value && typeof value === "object" ? value as Record<string, any> : {}; }

export const claudeProvider: ProviderAdapter = {
  name: "claude",
  buildCommand(context) {
    const args = ["--output-format", "stream-json", "--verbose", "--print"];
    if (context.sessionId) args.push("--resume", context.sessionId);
    if (context.settingsPath) args.push("--settings", context.settingsPath);
    else if (context.model) args.push("--model", context.model);
    if (context.readOnly) args.push("--permission-mode", "plan");
    else if (context.permissionMode === "bypassPermissions") args.push("--permission-mode", "bypassPermissions");
    if (context.test) args.push("--no-session-persistence", "--tools", "");
    args.push(...(context.extraArgs ?? []), "-p", context.prompt);
    return { command: "claude", args, cwd: context.workDir };
  },
  parseLine(line) {
    const raw = object(JSON.parse(line));
    if (raw.type === "assistant") {
      const message = object(raw.message);
      const events: ProviderEvent[] = [];
      for (const item of Array.isArray(message.content) ? message.content : []) {
        const block = object(item);
        if (block.type === "thinking" && block.thinking) events.push({ type: "thinking", payload: { text: block.thinking } });
        if (block.type === "text" && block.text) events.push({ type: "message_chunk", payload: { text: block.text, message_id: message.id } });
        if (block.type === "tool_use") events.push({ type: "tool_call", payload: { tool_call_id: block.id ?? block.tool_call_id, title: String(block.name ?? block.text ?? "Tool"), kind: block.name ?? block.kind ?? "other", status: "started", input: block.input ?? {} } });
        if (block.type === "tool_result") events.push({ type: "tool_call_update", payload: { tool_call_id: block.tool_use_id ?? block.tool_call_id, status: block.is_error ? "failed" : "completed", output: block.content ?? block.output } });
      }
      return events;
    }
    if (raw.type === "user") {
      const message = object(raw.message);
      const events: ProviderEvent[] = [];
      for (const item of Array.isArray(message.content) ? message.content : []) {
        const block = object(item);
        if (block.type !== "tool_result") continue;
        events.push({ type: "tool_call_update", payload: {
          tool_call_id: block.tool_use_id ?? block.tool_call_id,
          status: block.is_error ? "failed" : "completed",
          output: block.content ?? block.output ?? "",
        } });
      }
      return events;
    }
    if (raw.type === "result") {
      const usage = object(raw.usage);
      const events: ProviderEvent[] = [];
      if (usage.input_tokens || usage.output_tokens) events.push({ type: "usage_update", payload: { input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0, total_tokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0), read_tokens: usage.cache_read_input_tokens ?? 0, written_tokens: usage.cache_creation_input_tokens ?? 0 } });
      events.push({ type: raw.is_error ? "error" : "completed", payload: raw.is_error ? { message: raw.error || raw.result || "Claude execution failed" } : { stop_reason: raw.stop_reason, session_id: raw.session_id } });
      return events;
    }
    return [];
  },
};

function codexParams(raw: Record<string, any>): Record<string, any> { return object(raw.params ?? raw); }

export const codexProvider: ProviderAdapter = {
  name: "codex",
  buildCommand(context) {
    const args = context.sessionId
      ? ["exec", "resume", "--json", "--skip-git-repo-check"]
      : ["exec", "--json", "--skip-git-repo-check"];
    if (context.readOnly) {
      if (context.sessionId) args.push("-c", 'sandbox_mode="read-only"');
      else args.push("--sandbox", "read-only");
    }
    else if (context.permissionMode === "yolo") args.push("--dangerously-bypass-approvals-and-sandbox");
    else if (!context.sessionId) args.push("--sandbox", context.test ? "read-only" : "workspace-write");
    if (context.model) args.push("--model", context.model);
    if (context.test) args.push("--ephemeral");
    args.push(...(context.extraArgs ?? []));
    if (context.sessionId) args.push(context.sessionId);
    args.push(context.prompt);
    return { command: "codex", args, cwd: context.workDir };
  },
  parseLine(line) {
    const raw = object(JSON.parse(line));
    const method = String(raw.method ?? raw.type ?? "");
    const params = codexParams(raw);
    if (["thread/started", "thread.started"].includes(method)) return [{ type: "session", payload: { session_id: params.thread_id ?? raw.thread_id } }];
    if (["item/agentMessage/delta", "item.agent_message.delta"].includes(method)) return params.delta ? [{ type: "message_chunk", payload: { text: params.delta, message_id: params.item_id } }] : [];
    if (["item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item.reasoning.delta"].includes(method)) return params.delta ? [{ type: "thinking", payload: { text: params.delta } }] : [];
    if (["item/commandExecution/started", "item.started"].includes(method)) {
      const item = object(params.item);
      if (method === "item.started" && item.type === "mcp_tool_call") return [{ type: "tool_call", payload: { tool_call_id: item.id, title: String(item.tool ?? item.name ?? "MCP Tool"), kind: String(item.server ?? "mcp"), status: "started", input: item.arguments ?? item.input ?? {} } }];
      if (method === "item.started" && item.type !== "command_execution") return [];
      return [{ type: "tool_call", payload: { tool_call_id: params.item_id ?? item.id, title: params.command ?? item.command ?? "Command", kind: "execute", status: "started", input: { command: params.command ?? item.command, args: params.args } } }];
    }
    if (["item/commandExecution/outputDelta", "item.completed"].includes(method)) {
      const item = object(params.item);
      if (method === "item.completed" && item.type === "agent_message") return item.text ? [{ type: "message_chunk", payload: { text: item.text, message_id: item.id } }] : [];
      if (method === "item.completed" && item.type === "mcp_tool_call") return [{ type: "tool_call_update", payload: { tool_call_id: item.id, status: item.error ? "failed" : "completed", output: item.error ?? item.result ?? item.output } }];
      if (method === "item.completed" && item.type !== "command_execution") return [];
      return [{ type: "tool_call_update", payload: { tool_call_id: params.item_id ?? item.id, status: Number(item.exit_code ?? params.exit_code ?? 0) === 0 ? "completed" : "failed", output: params.delta ?? item.aggregated_output ?? item.output } }];
    }
    if (["item/plan/delta", "turn.plan.updated"].includes(method)) return [{ type: "plan", payload: { entries: params.entries ?? [{ content: params.delta ?? "", status: "pending" }] } }];
    if (["thread/tokenUsage/updated", "turn.completed"].includes(method)) {
      const usage = object(params.usage ?? params.token_usage);
      return [{ type: "usage_update", payload: { input_tokens: usage.input_tokens ?? usage.input ?? 0, output_tokens: usage.output_tokens ?? usage.output ?? 0, total_tokens: usage.total_tokens ?? usage.total ?? 0 } }];
    }
    if (["thread/closed", "thread.status.changed"].includes(method) && (method === "thread/closed" || params.status === "completed")) return [{ type: "completed", payload: { stop_reason: "end_turn", session_id: params.thread_id } }];
    if (method === "error" || method === "turn.failed") return [{ type: "error", payload: { message: params.message ?? object(params.error).message ?? "Codex execution failed" } }];
    return [];
  },
};

export function getProvider(name: AgentProvider): ProviderAdapter {
  if (name === "claude") return claudeProvider;
  if (name === "codex") return codexProvider;
  throw new Error(`Unsupported provider: ${name}`);
}
