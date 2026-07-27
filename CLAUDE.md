# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

AgentForge is a local-first coding agent workbench (TypeScript monorepo) that manages Claude Code / Codex agents via a SQLite-backed daemon, a Fastify REST/SSE API, and a React web UI. It is the Node.js rewrite of a prior Go implementation; the Go code has been removed but the SQLite schema and data migration semantics are preserved.

## Commands

Requires Node.js 24 LTS and Corepack (`corepack enable`). All commands run from the repo root.

```sh
pnpm install        # install workspace dependencies
pnpm dev            # Fastify + Vite dev servers via concurrently (daemon DISABLED)
pnpm build          # build web, server, and distributable CLI (tsup)
pnpm test           # run all Vitest suites once (web first, then packages)
pnpm test:watch     # vitest interactive watch
pnpm typecheck      # tsc --noEmit strict check across workspaces
pnpm start          # start WebUI + API + daemon on 127.0.0.1:4317
pnpm agentforge -- issue list      # run the CLI via tsx without building
```

`pnpm dev` starts Fastify and Vite but **intentionally does not run the task daemon** — agent tasks won't execute. Use `pnpm start` (or `agentforge web`) for the full daemon. The Vite dev server proxies `/api` to `127.0.0.1:4317`. Set `AGENTFORGE_DIR=<path>` to use an isolated data directory instead of `~/.agentforge`.

### Node version setup

The default `node` on this system is v20, but the project requires v24. Use `export PATH="/opt/homebrew/opt/node@24/bin:$PATH"` before running commands. Note: `pnpm` itself is installed under Node 20, so `pnpm rebuild` uses Node 20's node-gyp — native modules (better-sqlite3) compiled for v20 will fail with `ERR_DLOPEN_FAILED` under v24. To rebuild for v24:

```sh
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
cd node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3
npx node-gyp rebuild --release
```

### Running tests

Vitest is invoked at the root with no workspace config; it discovers `*.test.ts` files across all packages and apps. The root `pnpm test` runs the web suite (MSW + jsdom) first, then `vitest run --exclude 'apps/web/**'` for the packages:

```sh
pnpm vitest run packages/core/src/index.test.ts     # one file
pnpm vitest run packages/db                        # one package
pnpm vitest run packages/providers -t parseLine    # filter by test name
pnpm --filter @agentforge/web test                 # web UI tests only (MSW)
```

Web tests live in `apps/web/src/__tests__/` and mock the API with MSW (`handlers.ts` + `fixtures.ts`). Package tests use in-memory SQLite (`path: ":memory:"`) for service logic and temp on-disk DBs for backup/migration behavior.

### E2E tests (Playwright)

**Important**: Use `pnpm test:e2e`, NOT `npx playwright test` — the bare `playwright` binary resolves to Vitest in this project and the E2E config is only loaded via the `test:e2e` script (`--config=e2e/playwright.config.ts`).

```sh
pnpm test:e2e                           # run all E2E tests
pnpm test:e2e exploratory.spec.ts       # run one spec
pnpm test:e2e:ui                        # Playwright UI mode (best for debugging)
E2E_HEADED=true E2E_SLOWMO=200 pnpm test:e2e exploratory.spec.ts  # visible browser
```

The `webServer` config in `playwright.config.ts` auto-starts the E2E server (via `e2e/fixtures/bootstrap-entry.ts`) and waits for `/api/v1/health`. The test server uses a **noop model catalog** to avoid spawning real CLI processes — without this, `probeModelsDaily` would spawn Claude/Codex binaries on first run (no cache) and silently hang startup. Similarly, `e2e/fixtures/fake-runner.ts` provides a fake `MainAgentRunner` so tests don't invoke real agents.

E2E test helpers live in `e2e/support/helpers.ts` (`ChatPage`, `IssuesPage`, etc.) and seed data via `e2e/fixtures/seed.ts` (direct `fetch` to `/api/v1`). The exploratory DFS crawler framework lives in `e2e/support/exploratory/`.

## Architecture

### Workspace layout (pnpm + TS path aliases)

```
apps/
  web/      React 19 + Vite 6 + React Router 7 + TanStack Query 5 + Tailwind 4 + dnd-kit + Radix
  server/   Fastify 5 REST + SSE; owns Orchestrator + GitManager + daemon lifecycle (tsup)
  cli/      Commander CLI built to dist/index.cjs; also copies apps/web/dist for static serving
packages/
  shared/   TypeBox API schemas + DTOs + domain types + status enums (the type contract)
  core/     Pure state-machine + dispatch logic (no I/O)
  db/       better-sqlite3 + Drizzle: schema, migrations, AgentForgeRepository
  providers/Claude Code + Codex adapters (command build + NDJSON event parsing)
```

Path aliases (see `tsconfig.json`): `@agentforge/shared`, `@agentforge/core`, `@agentforge/db`, `@agentforge/providers`. Every `package.json` `./src/index.ts` is the barrel export for its package — do not duplicate shapes that already exist in `packages/shared`.

### Request / type contract

`packages/shared/src/index.ts` is the single source of truth for:
- Domain TS types (`Issue`, `Task`, `Agent`, `Project`, `Comment`, `Activity`, `ChatRoom`, `ChatMessage`, …) and status enums (`ISSUE_STATUSES`, `TASK_STATUSES`, `AGENT_STATUSES`, `PROVIDERS`, …).
- **TypeBox schemas** for every REST endpoint body/params/querystring. Fastify uses `@fastify/type-provider-typebox` so these schemas simultaneously validate input, serialize response types, and derive `Static<>` TS types. When you add or change an API, update the TypeBox schema in shared — the derived `Static<>` type and Fastify types stay in sync automatically.

### Data layer (`packages/db`)

- `better-sqlite3` (synchronous) + Drizzle ORM. DB opened with WAL + `foreign_keys = ON` + `busy_timeout = 5000`.
- `schema.ts` defines the Drizzle table map (used for ORM typing and query building). The **actual SQL** lives in `migrations.ts` (applied via `schema_migrations`; never edit an applied migration — add a new sequential entry; currently at version 016).
- `index.ts` exports the `AgentForgeRepository` class. Almost all reads and writes go through it; it owns the prepared-statement queries, soft-delete/restore/permanent-delete transactions, quota backfill, and the legacy-upgrade path (`backupBeforeBaseline` true by default — first run on an old Go DB writes a timestamped `.backup-*` first).
- All timestamps are produced by the local `timestamp()` helper (`YYYY-MM-DD HH:MM:SS`, space-separated) — not `Date.now()` or raw ISO. Use it for any new DB write.
- Data directory helpers: `dataDir()` (honors `AGENTFORGE_DIR`, else `~/.agentforge`), `databasePath()`, `workspacesRoot()`, `worktreesRoot()`.
- Domain errors thrown by the repository: `NotFoundError`, `ConflictError`, `GitConflictError` (extends ConflictError), `ModelUnavailableError` (from server's model-catalog). The server maps these to HTTP status codes.

### Soft-delete / restore / permanent-delete pattern

Entities (Project, Issue, Task, Agent) share a cross-cutting lifecycle: soft-delete sets `deleted_at` + `delete_batch_id` (a UUID grouping one cascaded deletion) + `deleted_by_type` (the entity type that triggered the cascade). Restore only recovers rows sharing the same `delete_batch_id`. Permanent-delete is a hard row removal that first requires a soft-delete. Active tasks block deletion. When adding a new entity or relation, follow this same three-phase pattern inside a `sqlite.transaction`.

### State machine + dispatch (`packages/core`)

Pure functions, no I/O — this is where status-transition and dispatch rules live and where changes require the least blast radius:
- `canTransitionAgent` / `canTransitionTask` / `canTransitionIssue` — allowed transitions for each entity.
- `dispatch({ agentStatus, activeTasks, maxConcurrent, quotaExhausted })` → `DispatchReason` (`"queued" | "deferred" | "target_unavailable" | "runtime_offline" | "quota_exhausted" | "internal_error"`). The Orchestrator calls this before launching each task.
- `extractMentions(content)` parses `@agent-name` mentions; `isQuotaExhausted(planType, used, limit)` checks quota.

### Provider adapters (`packages/providers`)

`getProvider(name)` returns a `ProviderAdapter` for `claude` or `codex`. Each adapter has:
- `buildCommand(ctx)` → `{ command, args, cwd }` — constructs the CLI invocation (resume via `sessionId`, permission mode, model, test flags).
- `parseLine(line)` → `ProviderEvent[]` — parses the provider's NDJSON stream (`stream-json` for Claude, JSON for Codex) into typed events (`session`, `message_chunk`, `thinking`, `tool_call`, `tool_call_update`, `usage_update`, `plan`, `completed`, `error`).

### Server (`apps/server`)

- `app.ts` — `buildServer()` wires repository, `EventHub`, `ModelCatalog`, `GitManager`, `Orchestrator`, `ChatCoordinator`, `MainAgentService`, and all `/api/v1/*` routes. It bundles the TypeBox schemas from shared for validation. The global error handler maps `NotFoundError`→404, `ConflictError`→409, `ModelUnavailableError`/validation→400, `GitConflictError`→code `GIT_CONFLICT`, else 500.
- `orchestrator.ts` — the task daemon loop. Every `intervalMs` (default 3000ms) it pulls `queuedTasks`, checks per-issue concurrency + project-root availability + `dispatch()` reason, then `execute()` spawns the provider CLI via `child_process.spawn` (detached process group on POSIX), streams stdout through `parseLine`, batches events into the DB (flush every 120ms / 20 events), and on close runs `git.finalizeTask` → `delivery_evidence` → `releaseTaskWorkspace`. It also recovers orphans on `start()`.
- `chat.ts` — the mention daemon loop (`ChatCoordinator`). Every 300ms it claims queued `@mentions`, routes them to agents, executes tool calls, and progresses mention status. Runs alongside the Orchestrator as a second daemon.
- `main-agent.ts` — `MainAgentService` handles the primary (isPrimary) agent's conversations and its tool execution (create/issue/assign/accept/reject/split project & issue, message_agent, etc.).
- `events.ts` — in-process `EventHub` (pub/sub) that broadcasts to the SSE endpoint (`/api/v1/events`). The web UI subscribes to these events for live updates.
- `git-manager.ts`, `delivery-evidence.ts`, `model-catalog.ts`, `workflow.ts`, `agent-test.ts` — workspace/worktree mgmt, before/after diffing, daily model probing, issue/project acceptance workflow, and agent "greeting" health checks.
- The server decorates Fastify with `repository` and `orchestrator`; `onReady` starts both daemons (unless `daemon: false`), `onClose` stops them and closes the DB.
- **Model probe on startup**: `buildServer()` calls `probeModelsDaily()` which spawns real Claude/Codex CLI processes (30s timeout each) to test model availability. On first run (no cache) this adds significant startup latency. The E2E test server bypasses this with a noop `modelCatalog` (see `e2e/fixtures/test-server.ts`). Runtime probe results are cached in SQLite (`provider-model-probe-daily-v1`) keyed by local date + model signature.

### CLI (`apps/cli`)

`index.ts` is the Commander entry. Subcommands: `web`, `daemon start|status`, `db migrate|backup`, `project create|load|delete|restore`, `issue list|create|update|comment|delete|restore`, `task delete|restore`. Build emits `dist/index.cjs` plus a copy of the web bundle for static hosting. Top-level flags: `--database`, `--workspace`.

### Web UI (`apps/web`)

Single large `App.tsx` with React Router routes (`/`, `/issues`, `/issues/:id`, `/projects`, `/projects/:id`, `/agents`, `/agents/:id`). Data fetching via TanStack Query against the `/api/v1` client in `api.ts`. Real-time updates via `EventSource("/api/v1/events")`. No separate page directory — page components and dialogs coexist in `App.tsx`. Theme preference (light/dark) is the only browser-persisted state (localStorage); all business data lives in SQLite.

## Conventions

- Strict TypeScript, 2-space indent, semicolons, `camelCase` vars/functions, `PascalCase` React components and exported types.
- `noUncheckedIndexedAccess` is on — index access may be `undefined`; handle it explicitly.
- Keep API contracts in `packages/shared`; never duplicate request/response shapes in apps. Provider-neutral logic stays in `core`/`db`, not inside a provider adapter.
- Business data lives in SQLite only; browser storage is for device preferences (theme) — not persisted app state.
- All user-facing strings and error messages in the codebase are written in **Chinese (Simplified)**; keep new UI text and `ConflictError`/`NotFoundError` messages in Chinese for consistency.
- The service binds `127.0.0.1` only and has no auth/RBAC by design — do not add network exposure.
- Name test files `*.test.ts` beside the source under test.

## Full delivery workflow (domain context)

Agent → Project (Git repo, managed or loaded) → Issue (with acceptance criteria) → Task (auto-created on assign or `@mention`). The daemon dispatches tasks, the agent works in the project root or a temporary `.agentforge/worktrees/<issue-id>` worktree, AgentForge auto-commits uncommitted changes, and the task lands `completed` → `in_review`. Acceptance walks each criterion against collected evidence, then `git merge --no-ff` to the base branch; rejection reopens the issue and re-dispatches. Entities support soft-delete / restore / permanent-delete in batches; active tasks block deletion.

## Docs

`docs/` holds architecture and migration notes (in Chinese): `migration-guide.md` (legacy Go DB upgrade), `nodejs-webui-migration-plan.md`, `multica-architecture.md` (Multica deep dive — the product benchmark), `acp-research.md` (ACP protocol landscape). `AGENTS.md` has the build/test/style contribution contract restated above.
