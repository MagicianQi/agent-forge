import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts"], format: ["esm"], platform: "node", target: "node20",
  outDir: "dist", clean: true, noExternal: [/^@agentforge\//],
  external: ["better-sqlite3", "fastify", "@fastify/cors", "@fastify/static", "@fastify/type-provider-typebox"], sourcemap: true,
});
