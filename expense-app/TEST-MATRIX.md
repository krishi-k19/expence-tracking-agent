# TEST-MATRIX — expense-app

Ralph-loop rules: work sections in order; after any fix, re-run the **entire section** and
every prior section (regression). A fix is never a band-aid: rewrite the code instead of
patching over symptoms. Every phase ships with tests for valid AND invalid operations.

Run: `docker compose run --rm test` (all vitest sections against the running stack).
Host scripts: `powershell -File scripts/persistence.ps1` (section 0.8).

## Section 0 — Scaffold & infra (phase 0)

| ID | Action | Expected |
|----|--------|----------|
| 0.1 | `docker compose up -d --build` | db healthy, app healthy on :3000, `/api/health` → 200 `{ok:true}` |
| 0.2 | `GET /api/auth/me` unauthenticated | 401 concise JSON error, no traceback |
| 0.3 | `POST /api/auth/login` seeded employee `alex@demo.dev` | 200, `Set-Cookie` session; `GET /api/auth/me` → role EMPLOYEE |
| 0.4 | `POST /api/auth/login` unknown email | 401 concise JSON error |
| 0.5 | `POST /api/auth/login` seeded manager `sam@demo.dev` | 200, role MANAGER |
| 0.6 | `POST /api/auth/logout` then `me` | 401 after logout |
| 0.7 | Seed script run twice | row counts for users/policies unchanged (idempotent upserts) |
| 0.8 | Create report + upload receipt → `compose down` → `compose up` | report and receipt file still present and served (named volume `pgdata` + receipts mount) |
| 0.9 | `compose down -v` (deliberate reset) → `up` | migrate deploy + seed run on fresh volume, app healthy |

## Section 1 — Core CRUD, permissions, status machine, policy (phase 1)

| ID | Action | Expected |
|----|--------|----------|
| 1.1 | Employee creates report | 201, status DRAFT |
| 1.2 | Employee B lists reports | sees only own; never A's |
| 1.3 | Employee B `GET` A's report | 403 |
| 1.4 | Owner `PATCH` title (DRAFT) | 200 |
| 1.5 | Owner `DELETE` draft report | 200, gone from list |
| 1.6 | Mutate report in SUBMITTED | 409 |
| 1.7 | Create expense, amount `75.50` | 201, stored as exact decimal |
| 1.8 | Create expense, amount `abc` / negative | 422 |
| 1.9 | Create expense, invalid category | 422 |
| 1.10 | Update then delete expense | 200 |
| 1.11 | Expense ops on another user's report | 403 |
| 1.12 | Upload receipt (multipart), fetch file | 201; file served byte-identical from volume |
| 1.13 | Attach receipt to expense: same report / **cross-report** | 200 / 409 + DB composite FK rejects direct write |
| 1.14 | Delete receipt (owner, DRAFT) | 200, file removed, `GET` file → 404 |
| 1.15 | Delete receipt of another user | 403 |
| 1.16 | WARN over-cap expense in summary | warning surfaced, submit allowed |
| 1.17 | BLOCK per-day-cap aggregate violation | submit refused |
| 1.18 | Expense > $25 without receipt | submit refused; attach receipt → passes |
| 1.19 | Submit report with zero expenses | 422 empty-report error |
| 1.20 | Submit with BLOCK violation | 422 itemized violations |
| 1.21 | Submit valid report; submit again | SUBMITTED + submittedAt; second → 409 |
| 1.22 | Reopen seeded REJECTED report / non-owner reopen | DRAFT + decision fields cleared / 403 |

## Section 2 — Manager review (phase 2)

| ID | Action | Expected |
|----|--------|----------|
| 2.1 | Manager queue | lists SUBMITTED reports only |
| 2.2 | Manager opens report | sees every expense + receipt image inline |
| 2.3 | Manager approves | APPROVED, decidedById set, employee sees status |
| 2.4 | Reject without note | 422 |
| 2.5 | Reject with note | REJECTED + note stored |
| 2.6 | Employee attempts decision | 403 |
| 2.7 | Decide already-decided report | 409 |
| 2.8 | Full loop: create→submit→reject→reopen→edit→resubmit→approve | ends APPROVED |

## Section 3 — Viber probe + AI agent (phase 3)

| ID | Action | Expected |
|----|--------|----------|
| 3.0 | `scripts/probe-viber.ts`: chat, tool-calling, structured output, vision | all pass; results in `docs/viber-probe.md` |
| 3.1 | Chat: "add a $12.40 lunch at Chipotle" | tool `create_or_update_expense` called; expense in DB matches |
| 3.2 | Upload receipt → agent extracts (vision) → user confirms | expense created with extracted fields, amounts never fabricated |
| 3.3 | Policy results relayed | agent output matches `check_policies` exactly |
| 3.4 | Agent `request_submit_approval` | PENDING ApprovalRequest, UI shows approval card |
| 3.5 | Second request while PENDING exists | returns existing request, no duplicate |
| 3.6 | Edit expense after request | request INVALIDATED; approving it → 409 |
| 3.7 | Approve valid request; re-POST approval | report SUBMITTED exactly once; repeat → 409 |
| 3.8 | Chat history across app restart | threads/messages persist (DB-backed, turn-based) |
| 3.9 | Chat on another user's report | 403 |

## Section 4 — Automation (phase 4)

| ID | Action | Expected |
|----|--------|----------|
| 4.1 | Portal app on :3001 | claim form served |
| 4.2 | Agent requests RUN_AUTOMATION (APPROVED report) → approve | run executes |
| 4.3 | Successful run | portal shows claim; log + screenshot stored |
| 4.4 | Run without approval | refused |
| 4.5 | Forced portal failure | run FAILED, log captured, report untouched |

## Section 5 — Regression & docs (phase 5)

| ID | Action | Expected |
|----|--------|----------|
| 5.1 | Full suite: sections 0–4 re-run in order | all green |
| 5.2 | Fresh clone: `down -v` → `up` → run both workflows demo | passes from scratch |
| 5.3 | Persistence + seed idempotency re-verified | 0.7, 0.8 green again |
| 5.4 | README, `docs/architecture.md`, ER diagram | complete and accurate |
| 5.5 | Production standalone build in compose | app runs from built output |
