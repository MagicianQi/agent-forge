import type { AgentTranscriptItem, DeliveryEvidence, Task, TaskEvent, TaskStatus } from "@agentforge/shared";

type Payload = Record<string, unknown>;

function object(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Payload : {};
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return JSON.stringify(value, null, 2);
}

function mergeText(current: string, next: string): string {
  if (!next || current === next || current.endsWith(next)) return current;
  if (!current) return next;
  if (next.startsWith(current)) return next;
  return current + next;
}

function toolSummary(name: string, input: unknown): string | null {
  const values = object(input);
  const preferred = ["command", "file_path", "path", "query", "pattern", "url", "subject", "description"];
  for (const key of preferred) {
    const value = values[key];
    if (typeof value === "string" && value.trim()) return value.trim().replace(/\s+/g, " ").slice(0, 180);
  }
  const first = Object.values(values).find((value) => ["string", "number", "boolean"].includes(typeof value));
  if (first !== undefined) return String(first).replace(/\s+/g, " ").slice(0, 180);
  return name && name !== "工具调用" ? name : null;
}

function fallbackToolResults(event: TaskEvent): TaskEvent[] {
  if (event.eventType !== "raw_provider_event") return [];
  const envelope = object(event.payload);
  if (envelope.provider !== "claude") return [];
  const raw = object(envelope.raw);
  if (raw.type !== "user") return [];
  const message = object(raw.message);
  const content = Array.isArray(message.content) ? message.content : [];
  return content.flatMap((value, index) => {
    const block = object(value);
    if (block.type !== "tool_result") return [];
    return [{
      id: `${event.id}:tool-result:${index}`,
      taskId: event.taskId,
      eventType: "tool_call_update",
      payload: {
        tool_call_id: block.tool_use_id ?? block.tool_call_id,
        status: block.is_error ? "failed" : "completed",
        output: block.content ?? block.output ?? "",
        source: "legacy_raw_provider_event",
      },
      createdAt: event.createdAt,
    }];
  });
}

export function buildAgentTranscript(tasks: Task[], events: TaskEvent[]): AgentTranscriptItem[] {
  const items: AgentTranscriptItem[] = [];
  const toolIndexes = new Map<string, number>();
  const canonicalToolUpdates = new Set(events.filter((event) => event.eventType === "tool_call_update").map((event) => String(object(event.payload).tool_call_id ?? "")).filter(Boolean));
  let lastMessageId: string | null = null;

  const append = (event: TaskEvent): void => {
    const payload = object(event.payload);
    if (["raw_provider_event", "completed", "session", "plan"].includes(event.eventType)) return;
    if (event.eventType === "user_message" || event.eventType === "message_chunk") {
      const role = event.eventType === "user_message" ? "user" : "agent";
      const value = text(payload.text);
      if (!value) return;
      const messageId = typeof payload.message_id === "string" ? payload.message_id : null;
      const previous = items.at(-1);
      const canMerge = role === "agent" && previous?.type === "message" && previous.role === role && previous.taskId === event.taskId
        && ((messageId && messageId === lastMessageId) || (!messageId && !lastMessageId));
      if (canMerge) {
        previous.text = mergeText(previous.text, value);
        previous.updatedAt = event.createdAt;
      } else {
        items.push({ id: event.id, type: "message", taskId: event.taskId, role, text: value, createdAt: event.createdAt, updatedAt: event.createdAt });
      }
      lastMessageId = messageId;
      return;
    }
    lastMessageId = null;
    if (event.eventType === "thinking") {
      const value = text(payload.text);
      if (!value) return;
      const previous = items.at(-1);
      if (previous?.type === "thinking" && previous.taskId === event.taskId) {
        previous.text = mergeText(previous.text, value);
        previous.updatedAt = event.createdAt;
      } else {
        items.push({ id: event.id, type: "thinking", taskId: event.taskId, text: value, createdAt: event.createdAt, updatedAt: event.createdAt });
      }
      return;
    }
    if (event.eventType === "tool_call") {
      const toolCallId = String(payload.tool_call_id ?? event.id);
      const name = String(payload.title ?? payload.kind ?? "工具调用");
      toolIndexes.set(toolCallId, items.length);
      items.push({ id: event.id, type: "tool", taskId: event.taskId, toolCallId, name, kind: String(payload.kind ?? "other"), status: payload.status === "failed" ? "failed" : "started", summary: toolSummary(name, payload.input), input: payload.input ?? {}, output: null, createdAt: event.createdAt, updatedAt: event.createdAt });
      return;
    }
    if (event.eventType === "tool_call_update") {
      const toolCallId = String(payload.tool_call_id ?? event.id);
      const index = toolIndexes.get(toolCallId);
      const existing = index === undefined ? undefined : items[index];
      const status = payload.status === "failed" ? "failed" : payload.status === "started" ? "started" : "completed";
      if (existing?.type === "tool") {
        const output = payload.output;
        existing.output = typeof existing.output === "string" && typeof output === "string" ? mergeText(existing.output, output) : output ?? existing.output;
        existing.status = status;
        existing.updatedAt = event.createdAt;
      } else {
        toolIndexes.set(toolCallId, items.length);
        items.push({ id: event.id, type: "tool", taskId: event.taskId, toolCallId, name: "工具结果", kind: "other", status, summary: null, input: {}, output: payload.output ?? payload, createdAt: event.createdAt, updatedAt: event.createdAt });
      }
      return;
    }
    if (event.eventType === "task_lifecycle") {
      const status = String(payload.status ?? "") as TaskStatus;
      if (["queued", "dispatched", "running", "completed", "failed", "cancelled"].includes(status)) items.push({ id: event.id, type: "task_boundary", taskId: event.taskId, status, createdAt: event.createdAt });
      return;
    }
    if (event.eventType === "usage_update") {
      items.push({ id: event.id, type: "usage", taskId: event.taskId, inputTokens: Number(payload.input_tokens ?? 0), outputTokens: Number(payload.output_tokens ?? 0), totalTokens: Number(payload.total_tokens ?? 0), createdAt: event.createdAt });
      return;
    }
    if (event.eventType === "delivery_evidence") {
      items.push({ id: event.id, type: "delivery", taskId: event.taskId, evidence: event.payload as DeliveryEvidence, createdAt: event.createdAt });
      return;
    }
    if (["error", "stderr", "delivery_evidence_error"].includes(event.eventType)) {
      items.push({ id: event.id, type: "error", taskId: event.taskId, source: event.eventType as "error" | "stderr" | "delivery_evidence_error", message: text(payload.message ?? payload.text ?? event.payload), createdAt: event.createdAt });
      return;
    }
    if (event.eventType === "greeting_result") {
      items.push({ id: event.id, type: "greeting_result", taskId: event.taskId, ok: Boolean(payload.ok), durationMs: Number(payload.duration_ms ?? 0), createdAt: event.createdAt });
    }
  };

  for (const event of events) {
    append(event);
    for (const fallback of fallbackToolResults(event)) {
      const id = String(object(fallback.payload).tool_call_id ?? "");
      if (!id || !canonicalToolUpdates.has(id)) append(fallback);
    }
  }

  const taskStatuses = new Map(tasks.map((task) => [task.id, task.status]));
  for (const item of items) {
    if (item.type !== "tool" || item.status !== "started") continue;
    const taskStatus = taskStatuses.get(item.taskId);
    if (taskStatus === "failed" || taskStatus === "cancelled") item.status = "failed";
  }
  return items;
}
