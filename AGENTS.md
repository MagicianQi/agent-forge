# Repository Guidelines

## Project Overview

AgentForge is a local-first TypeScript monorepo for running and coordinating Claude Code and Codex agents. It uses pnpm workspaces, Fastify 5, React 19/Vite, better-sqlite3 with Drizzle typing, and a SQLite-backed task/chat daemon. The old Go implementation is gone, but its database and migration compatibility remain supported.

## Repository Layout

```text
apps/web/       React/Vite UI, TanStack Query, React Router, Tailwind, Radix, dnd-kit
apps/server/    Fastify REST + SSE API, orchestrator, chat daemon, Git lifecycle
apps/cli/       Commander CLI; builds the distributable agentforge binary and bundled web assets
packages/shared TypeBox schemas, DTOs, domain types, and status/provider enums
packages/core   Pure state-transition and dispatch logic; no I/O
packages/db     better-sqlite3/Drizzle schema, repository, migrations, and transcripts
packages/providers Claude/Codex command builders and NDJSON event parsers
e2e/            Playwright config, fixtures, fake runner, seed data, and browser specs
docs/           Architecture, migration, and research notes
```

The `package.json` exports in each workspace point at `src/index.ts`. TypeScript path aliases are defined in the root `tsconfig.json` for the four shared packages.

## Runtime and Commands

Use Node.js 24 or newer and pnpm 10.15.1 via Corepack. Run commands from the repository root:

```sh
corepack enable
pnpm install
pnpm dev             # Fastify + Vite; deliberately starts with --no-daemon
pnpm build           # web, server, then distributable CLI
pnpm test            # web Vitest suite, then all non-web Vitest suites
pnpm typecheck       # strict root TypeScript check
pnpm start           # bundled WebUI + API + task/chat daemons
pnpm agentforge -- issue list
```

The app binds to `127.0.0.1:4317` by default. Vite runs on `127.0.0.1:5173` and proxies `/api` to the API. `pnpm dev` does not execute queued tasks; use `pnpm start` or `agentforge web` when daemon execution is needed. `AGENTFORGE_DIR=<path>` isolates the database and workspace roots from the default `~/.agentforge`.

Useful focused commands:

```sh
pnpm vitest run packages/core/src/index.test.ts
pnpm vitest run packages/db
pnpm vitest run packages/providers -t parseLine
pnpm --filter @agentforge/web test
pnpm test:watch
```

For browser tests, use the package scripts so the correct config is loaded:

```sh
pnpm test:e2e
pnpm test:e2e exploratory.spec.ts
pnpm test:e2e:ui
E2E_HEADED=true E2E_SLOWMO=200 pnpm test:e2e exploratory.spec.ts
```

The Playwright fixture starts an isolated server, uses a noop model catalog, and injects a fake agent runner. Do not let E2E tests spawn real Claude/Codex CLIs. E2E tests should seed through the API or fixture helpers, not rely on a developer database.

## Architecture and Boundaries

- `packages/shared/src/index.ts` is the single source of truth for REST TypeBox schemas and derived `Static<>` types. Update it when an API contract changes; do not duplicate request/response shapes in apps.
- `packages/core` must remain provider-neutral and side-effect free. Keep transition rules (`canTransition*`), dispatch decisions, mention parsing, and quota logic there.
- `packages/db` owns SQLite access. `schema.ts` supplies Drizzle table typing, while the applied SQL migration list is in `packages/db/src/migrations.ts` (currently version 017). Never edit an applied migration; append a new sequential migration and preserve legacy upgrade behavior.
- Repository writes use the local `timestamp()` helper (`YYYY-MM-DD HH:MM:SS`), not `Date.now()` or raw ISO strings. Database business data belongs in SQLite; browser storage is only for device preferences.
- `apps/server/src/app.ts` wires routes, schemas, repository, EventHub, ModelCatalog, GitManager, Orchestrator, ChatCoordinator, and MainAgentService. Fastify maps domain errors to HTTP responses.
- The orchestrator polls queued tasks, applies `dispatch()`, spawns provider CLIs, parses provider events, batches task events into SQLite, records delivery evidence, and finalizes Git state. The chat coordinator separately claims queued `@mentions` and runs chat/tool delivery.
- Provider adapters only build provider commands and parse provider output. Do not place general scheduling or business rules in them.
- Git work is recorded in the repository. Each Issue has an `agentforge/issue-…` branch; concurrent work in one project uses `<project>/.agentforge/worktrees/<issue-id>`. Acceptance merges with `git merge --no-ff`; dirty roots, conflicts, invalid branches, and unsafe worktree removal must remain explicit conflicts.

## Database and Compatibility Rules

The default database is `~/.agentforge/agentforge.db`. An old Go database is backed up with a timestamped sibling backup before baseline/missing migrations are applied. Existing migrations must remain immutable. Current migrations include soft deletion, Git lifecycle, acceptance evidence, primary-agent conversations, persistent multi-agent chat, tool confirmation, and chat session/project context.

Projects can be managed repositories or loaded existing repositories. Do not delete an externally loaded repository automatically. Soft-delete/restore/permanent-delete behavior is shared by Agents, Projects, Issues, and Tasks: active tasks block deletion, restore is limited to the same deletion batch, and permanent deletion requires a prior soft delete. Deleting a Task does not roll back Git commits.

## Coding Style

Use strict TypeScript, two-space indentation, semicolons, and double-quoted strings consistent with the existing code. Use `camelCase` for variables/functions, `PascalCase` for React components and exported types, and descriptive `*.test.ts` / `*.test.tsx` names beside the code they cover. Prefer existing repository helpers and shared types over new abstractions. Keep provider-neutral logic out of adapters and keep API contracts in `packages/shared`.

## Testing Expectations

Add tests for state transitions, validation and HTTP error responses, database transactions and legacy upgrades, migration compatibility, provider event parsing, Git lifecycle, chat delivery, and UI behavior. Use `:memory:` SQLite for service logic and temporary on-disk databases for backup/migration tests. For WebUI tests, use the existing MSW handlers and fixtures. Run `pnpm typecheck`, `pnpm test`, and `pnpm build` before handing off; run `pnpm test:e2e` for changes affecting browser flows, daemon integration, API contracts, or routing.

## Security and Operational Boundaries

The service has no login or RBAC and must remain loopback-only by default. Do not expose it through a public reverse proxy or port forward. Agent processes inherit local CLI credentials and run in the Issue project root or an in-project worktree. AgentForge does not automatically push, pull, contact GitHub, or change global Git identity.

## Change and PR Guidance

Preserve unrelated work in a dirty checkout. Use concise imperative commit subjects, such as `Add task retry API`, and keep unrelated changes separate. PR descriptions should state the user-visible result, list verification commands, link relevant issues, and include screenshots for WebUI changes. Explicitly call out SQLite migrations, data compatibility, provider command changes, Git/worktree behavior, and any deviation from loopback-only operation.
