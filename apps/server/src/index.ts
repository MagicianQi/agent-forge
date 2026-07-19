import { buildServer, type BuildServerOptions } from "./app.js";

export async function startServer(options: BuildServerOptions & { host?: string; port?: number } = {}): Promise<Awaited<ReturnType<typeof buildServer>>> {
  const app = await buildServer(options);
  await app.listen({ host: options.host ?? "127.0.0.1", port: options.port ?? 4317 });
  return app;
}

export { buildServer } from "./app.js";
export { EventHub } from "./events.js";
export { Orchestrator } from "./orchestrator.js";
export { GitManager } from "./git-manager.js";
export { AgentForgeWorkflow } from "./workflow.js";
