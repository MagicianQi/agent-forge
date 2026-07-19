# Repository Guidelines

## Project Structure & Module Organization

AgentForge is a pnpm TypeScript monorepo. `apps/web/` contains the React/Vite interface, `apps/server/` owns Fastify routes, SSE, and daemon lifecycle, and `apps/cli/` provides the `agentforge` command. Shared code lives in `packages/`: `core/` for state machines and dispatch rules, `db/` for SQLite schema, migrations, and repositories, `providers/` for Claude/Codex adapters, and `shared/` for TypeBox schemas and DTOs. Keep design and migration notes in `docs/`.

## Build, Test, and Development Commands

Use Node.js 24 LTS and pnpm 10 from the repository root:

```sh
corepack enable
pnpm install       # install all workspace dependencies
pnpm dev           # run Fastify and Vite; daemon disabled
pnpm build         # build Web, server, and distributable CLI
pnpm test          # run Vitest once
pnpm typecheck     # run strict TypeScript checks
pnpm start         # start WebUI, API, and daemon on 127.0.0.1:4317
```

Set `AGENTFORGE_DIR` to an isolated directory for manual database testing.

## Coding Style & Naming Conventions

Use strict TypeScript, two-space indentation, semicolons, `camelCase` variables/functions, and `PascalCase` React components and exported types. Keep API contracts in `packages/shared`; do not duplicate request or response shapes in apps. Provider-neutral execution logic belongs outside provider adapters. Name migrations sequentially, for example `packages/db/migrations/003_add_task_index.sql`, and never edit an applied migration. Business data must remain in SQLite; browser storage is only for device preferences such as theme.

## Testing Guidelines

Vitest files live beside source as `*.test.ts`. Cover state transitions, validation failures, database transactions, legacy upgrades, provider event parsing, and API status/error responses. Use in-memory SQLite for service tests and temporary on-disk databases for backup or migration behavior. Before submitting, run `pnpm typecheck`, `pnpm test`, and `pnpm build`.

## Commit & Pull Request Guidelines

No Git history is available in this checkout. Use concise imperative subjects, such as `Add task retry API`, and separate unrelated changes. Pull requests should explain the user-visible outcome, list verification commands, link relevant issues, and include screenshots for WebUI changes. Explicitly call out SQLite migrations, data compatibility, provider command changes, and any deviation from loopback-only operation.
