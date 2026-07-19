import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"], format: ["cjs"], platform: "node", target: "node20",
  outExtension: () => ({ js: ".cjs" }),
  outDir: "dist", clean: true, noExternal: [/^@agentforge\//], external: ["better-sqlite3"], sourcemap: true,
});
