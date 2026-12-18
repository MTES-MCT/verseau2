# Project: Verseau2

## Quick Context

Application de dépôts de fichiers et de tableaux de bord d’autosurveillance des eaux usées. Monorepo TypeScript: NestJS 12 backend (HTTP API + async worker) and React 19 frontend (Vite, DSFR). PostgreSQL, pg-boss queues, S3 storage, SFTP/FTP export.

## Commands

```bash
pnpm test                            # Run every workspace test script
pnpm --filter back test:unit         # Backend unit tests
pnpm --filter back test:e2e          # Backend e2e tests (testcontainers)
pnpm --filter back test:e2e:api-worker # E2E tests with API + worker
pnpm --filter front check            # Frontend TypeScript check
pnpm --filter front test             # Frontend unit tests
pnpm --filter front exec vitest run <file> # Run a single frontend test file
pnpm test:e2e                       # Run Cypress/Gherkin against an isolated full stack (Docker)
pnpm --filter e2e check             # Browser E2E TypeScript check
pnpm build                           # Production build (front + back)
pnpm --filter back lint              # Lint backend
pnpm --filter front lint             # Lint frontend
```

## Run the app in the development container

From the repository root, run:

```bash
pnpm dev:container
```

This starts the frontend (default **http://localhost:5180**), the API (default **http://localhost:3010/api**), and the background worker. It expects local PostgreSQL and S3Mock to be running. See `devops/local/start-dev.sh` for the default service addresses.

The startup script selects the first free frontend port in 5180–5190 and API port in 3010–3020. Set `FRONTEND_PORT` or `PORT` to start the search higher in its range. The script prints the selected URLs; the frontend API URL, allowed frontend origin, and OIDC callback use the selected ports by default. Check `/api/auth/login` on the API port and look for `Worker application ready` in the logs to verify backend startup.

## Memory System

This project uses two memory layers in `.agent-memory/`. Open the relevant files on demand.

### Layer 1: Static Identity (read mostly)

_Rarely changes. Defines the project DNA._

- `.agent-memory/project-brief.md` -- Goals, scope, stakeholders
- `.agent-memory/architecture.md` -- System design, dual-process backend, hexagonal architecture, data flow
- `.agent-memory/tech-context.md` -- Stack, dependencies, setup, path aliases, constraints
- `.agent-memory/conventions.md` -- Code style, naming, git, testing patterns

### Layer 2: Accumulated Experience (curated over time)

_Grows over time but should stay concise and reusable._

- `.agent-memory/lessons-learned.md` -- Compact macro-topic index; use it to select relevant lessons
- `.agent-memory/lessons/<topic>.md` -- One file per broad topic, with short sections per lesson; no topic subfolders

## Session Protocol

### Start of session

1. Load only the Layer 1 files relevant to the task.
2. Read `.agent-memory/lessons-learned.md`, then only the relevant topics or sections. Skip topic files when nothing matches.

### End of session

Most sessions don’t need a lesson. Record a finding only if it’s new, durable, and likely to change how a future agent handles a different task. Skip routine implementation details, one-off debugging notes, and anything already documented. If a finding improves an existing lesson, update that lesson instead of adding another.

1. If there’s a lesson to record, read the matching sections in `.agent-memory/lessons/<topic>.md` before editing. Reuse broad topics; keep specific subjects as lesson headings, with 1–3 sentences per lesson and roughly 100 lines per topic. Label feature-branch or environment-specific observations.
2. Maintain links and one-line selection cues in `.agent-memory/lessons-learned.md` when topics are added, renamed, removed, or change scope.
3. Update affected Layer 1 references when verified code or configuration changes make them stale.

## Critical Rules

- Use pnpm, not npm or yarn
- Never create or change PostgreSQL migrations during feature development. Load the [defer-postgres-migrations skill](.claude/skills/defer-postgres-migrations/SKILL.md) when working on schema changes. A separate script generates migrations once the feature is ready to merge.
- Run the relevant tests/checks before considering your task finished; if they cannot be run, state why
