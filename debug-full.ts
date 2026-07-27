import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "./apps/server/src/index.js";
import { createFakeRunner } from "./e2e/fixtures/fake-runner.js";

const tmp = mkdtempSync(join(tmpdir(), "agentforge-e2e-"));
const databasePath = join(tmp, "agentforge.db");
const staticDir = resolve(import.meta.dirname, "apps/web/dist");

console.log("[1] Starting server...");
try {
  const app = await startServer({
    host: "127.0.0.1",
    port: 4318,
    databasePath,
    logger: false,
    daemon: false,
    staticDir,
    mainAgentRunner: createFakeRunner(),
  });
  console.log("[2] Server started!");

  setTimeout(async () => {
    await app.close();
    rmSync(tmp, { recursive: true, force: true });
    process.exit(0);
  }, 3000);
} catch (err) {
  console.error("[ERROR]", err);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
}
