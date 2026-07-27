import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../../apps/server/src/index.js";
import type { ProviderModelCatalog } from "../../apps/server/src/model-catalog.js";
import type { FakeRunnerOptions } from "./fake-runner.js";
import { createFakeRunner } from "./fake-runner.js";

export interface TestServer {
  baseURL: string;
  close: () => Promise<void>;
}

export interface LaunchOptions {
  port?: number;
  fakeRunner?: FakeRunnerOptions;
}

/** 不探测真实 CLI 的空模型目录（避免启动时 spawn 外部进程导致挂起） */
function createNoopModelCatalog(): ProviderModelCatalog {
  return {
    list: () => [],
    resolve: () => ({}),
  };
}

export async function launchTestServer(options: LaunchOptions = {}): Promise<TestServer> {
  const port = options.port ?? 4318;
  const tmp = mkdtempSync(join(tmpdir(), "agentforge-e2e-"));
  const databasePath = join(tmp, "agentforge.db");
  const baseURL = `http://127.0.0.1:${port}`;
  const staticDir = resolve(import.meta.dirname, "../../apps/web/dist");

  const app = await startServer({
    host: "127.0.0.1",
    port,
    databasePath,
    logger: false,
    daemon: true,
    staticDir,
    mainAgentRunner: createFakeRunner(options.fakeRunner),
    modelCatalog: createNoopModelCatalog(),
  });

  await app.ready();

  return {
    baseURL,
    close: async () => {
      await app.close();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
