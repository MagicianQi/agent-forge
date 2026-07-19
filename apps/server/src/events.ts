import type { RealtimeEvent } from "@agentforge/shared";

type Listener = (event: RealtimeEvent) => void;

export class EventHub {
  private listeners = new Set<Listener>();
  private sequence = 0;

  emit(type: string, data: unknown): RealtimeEvent {
    const event: RealtimeEvent = { id: String(++this.sequence), type, data, timestamp: new Date().toISOString() };
    for (const listener of this.listeners) listener(event);
    return event;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
