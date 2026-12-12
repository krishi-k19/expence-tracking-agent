# Expense Reimbursement — Agentic AI Demo

A two-sided expense reimbursement app for ISBA2438: employees manage expense
reports and talk to an AI agent that edits reports for them; managers review
and decide; an approved report can be "reimbursed" by an autonomous browser
worker that fills a simulated external reimbursement portal.

Standard stack: **Next.js (App Router, TypeScript) · PostgreSQL · Prisma ·
LangGraph.js (Viber LLM API) · tesseract.js OCR · Playwright · Docker
Compose**. Everything runs in containers; nothing runs on the host except
Docker.

## Quick start (fresh checkout)

Prerequisites: Docker Desktop (with the Compose plugin). Nothing else —
the host never runs Node; everything builds and runs in containers.

```powershell
git clone <repo-url>
cd <cloned-repo>                # enter the cloned repository first
cd expense-app                  # the compose file lives in this subdirectory
Copy-Item .env.example .env     # cp .env.example .env on macOS/Linux
# edit .env and set VIBER_API_KEY (the AI chat needs a real key; login,
# CRUD, OCR, the portal and the worker run without it)
docker compose up -d --build
# wait for `app` to report (healthy) in `docker compose ps`, then:
start http://localhost:3000        # app
start http://localhost:3001        # simulated reimbursement portal
```

First boot applies migrations and seeds 3 users and 3 policy rules:

| email       | role    |
|-------------|---------|
| alex@demo.dev | EMPLOYEE |
| pat@demo.dev  | EMPLOYEE |
| sam@demo.dev  | MANAGER  |

Login is email-only (demo). `.env.example` documents every variable
(`DATABASE_URL`, `SESSION_SECRET`, `RECEIPTS_DIR`, `VIBER_API_KEY`,
`VIBER_BASE_URL`, `VIBER_MODEL`, `AUTOMATION_TOKEN`, `APP_URL`,
`PORTAL_URL`, `POLL_MS`, `DATA_DIR`, `SCREENSHOTS_DIR`, `TEST_BASE_URL`).

## What to try

1. Log in as **alex**, create a report, add expenses (with a receipt photo —
   the server OCRs it with tesseract.js), then open the chat panel and say
   *"add a 12.50 lunch at Hackersquad Cafe from 2026-12-01"*. The agent uses
   tools (`create_or_update_expense`, `check_policies`, …); one receipt can
   back several line items (attach it to each); dangerous actions
   (submit, run automation) require your explicit approval via an approval
   card.
2. Submitting a report requires every expense to carry its confirmation
   checkbox, and a report with a policy **BLOCK** violation is refused
   (e.g. a `40.00` meal over the per-expense cap without a receipt).
   **WARN** violations surface but do not block. Unchecking a confirmation
   box kills a pending submission approval.
3. Log in as **sam** (manager), open the queue, and approve or reject (note
   required on rejection). Editing the draft report invalidates any pending
   approval via a `stateHash` snapshot of its content (title, expenses,
   receipt wiring, confirmations).
4. Back as **alex** on an **APPROVED** report: ask the agent to *request the
   money through the automation*. After you approve the `RUN_AUTOMATION`
   card, a Playwright worker queues, fills the form at
   `http://portal:3001`, and stores a screenshot + log on the run.

## Layout

- `src/core/` — pure domain logic (policy engine, money as `Decimal`,
  status machine) and services (reports, expenses, receipts, approvals,
  chat). All business rules live here, never in the LLM.
- `src/agent/` — LangGraph agent, tool definitions, prompts. Turn-based:
  one `POST /api/chat` turn = one graph run; history is persisted in
  `AgentThread`/`AgentMessage` (no checkpointer).
- `src/app/` — UI pages and REST-ish route handlers.
- `portal/` — the fake external reimbursement portal (server-rendered form,
  claims persisted to its own volume).
- `automation/` — the headless Playwright worker (claims runs over an
  authenticated API, drives the portal, reports SUCCESS/FAILED with a log).
- `prisma/` — schema + committed migrations + idempotent seed.
- `tests/` — the vitest suite: `phase0`–`phase4` (TEST-MATRIX sections 0–4),
  plus the isolated reliability suites: concurrency (locks, leases, atomic
  results), portal storage durability, input-validation gaps, and Playwright
  browser tests for the manual UI flows.

## Tests

Both suites run in the `test` container, which mounts this directory as its
source tree. From a fresh checkout (or after pulling changes), the Prisma
client must be generated inside the container before typecheck/tests — both
commands below do that explicitly, so they are reproducible as-is.

```powershell
# Full suite (sections 0-4 + reliability + browser tests) against BOTH stacks:
docker compose --profile test-isolated up -d --build
# wait for `app` AND `app-test` to report (healthy) in `docker compose ps`, then:
docker compose run --rm --no-deps --entrypoint sh test -c "npx prisma generate && npm run typecheck && npm test"

# Reliability + UI suite on its own stack (own Postgres, app, portal volumes)
# — never starts or touches the main app, its Postgres, or its volumes:
powershell -ExecutionPolicy Bypass -File scripts/test-isolated.ps1
# (starts db-test + app-test + portal-test, waits for health, generates the
#  Prisma client, then runs: concurrency, portal storage, agent scoping,
#  confirmation, validation, browser tests)

# The scripts below need the main stack up:
powershell -ExecutionPolicy Bypass -File scripts/persistence.ps1        # data survives recreate
powershell -ExecutionPolicy Bypass -File scripts/phase4-failure.ps1     # worker marks the queued run FAILED when the portal is down
```

The browser tests run headless Chromium inside the `test` container
(Debian-based `dev` image; browsers are baked in at build time).

## Production build

The `app` service builds the `runner` stage: a Next.js standalone server
with migrations + seed applied by the entrypoint. OCR language data is
baked into the image (no runtime download). The `runner` stage is Alpine;
the `deps`/`dev`/`build` stages are Debian (the test container runs
Playwright's Chromium, which needs glibc), and the Prisma client bundles
query engines for both platforms (`binaryTargets`). The `test` service
builds the `dev` stage and mounts the source for live edits.

## Viber LLM probe

See `docs/viber-probe.md` for the capability probe results (chat: pass,
tool-calling: pass, structured output: near-pass, vision: unsupported —
which is why receipts are OCR'd locally and the agent reads the text).
