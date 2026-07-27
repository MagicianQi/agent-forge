import type { MainAgentRunner } from "../../apps/server/src/main-agent.js";

export interface FakeRunnerOptions {
  message?: string;
  tools?: Array<{ name: string; arguments: Record<string, unknown> }>;
  mentions?: Array<{ agentId: string; reason?: string }>;
  delayMs?: number;
}

export function createFakeRunner(opts: FakeRunnerOptions = {}): MainAgentRunner {
  return async ({ agent, prompt }) => {
    if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    const message = opts.message ?? `${agent.name} 已回复: ${(prompt ?? "").slice(0, 30)}`;
    return {
      text: JSON.stringify({
        message,
        tools: opts.tools ?? [],
        mentions: opts.mentions ?? [],
        memory: null,
      }),
      sessionId: `e2e-session-${agent.id}`,
    };
  };
}
