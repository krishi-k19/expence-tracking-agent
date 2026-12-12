# Architecture

## Layers

```
UI (client components, role-aware)
  │  fetch + session cookie
  ▼
Route handlers (src/app/api/**)      ← thin: auth + validation + delegate
  │
  ▼
Core services (src/core/services/)   ← all business rules, permissions, money
  │
  ├── Domain (src/core/domain/)      ← policy engine, status machine, Decimal math
  ├── Prisma client                  ← PostgreSQL, committed migrations
  └── Agent (src/agent/)             ← LangGraph.js + Viber LLM, tool-calling
```

The **LLM never mutates anything directly**. Every tool call goes through
the same services the REST API uses, so authorization and validation apply
identically to human and agent traffic.

## Report lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> SUBMITTED: submit (owner; every expense confirmed; ≥1 expense; no BLOCK violations)
    SUBMITTED --> APPROVED: manager approves
    SUBMITTED --> REJECTED: manager rejects (note required)
    REJECTED --> DRAFT: owner reopens (decision fields cleared)
```

Submit-time policy evaluation loads active `PolicyRule` rows
(`PER_EXPENSE_CAP`, `PER_DAY_CAP`, `RECEIPT_REQUIRED_ABOVE`) and classifies
violations by severity: `BLOCK` refuses submission, `WARN` is surfaced in
the UI. Violations are never stored with the report — they are recomputed
on every read (report page, manager queue) and inside the submit
transaction from the current expenses and the active rules, so a rule or
expense change is reflected immediately.

## Agentic approvals

Two operations are gated behind explicit human approval because they are
irreversible from the user's point of view:

- `SUBMIT_CLAIM` — the agent may not submit a report by itself.
- `RUN_AUTOMATION` — the agent may not spend the money by itself.

`createApproval` snapshots the report's content state: a SHA-256
`stateHash` over the title, every expense ordered by id (category, amount,
date, description, linked receipt ids, confirmed flag) and the ids of
unattached receipts; the JSON `payload` stores the expense count. Any
subsequent mutation of the report re-hashes the state and invalidates
`PENDING` approvals — including an employee unchecking an expense's
confirmation box, which kills a pending submission approval immediately
(confirmation flips are part of the hash).
`decideApproval` recomputes the hash inside its transaction: a stale
approval gets `409` and is marked `INVALIDATED`. A partial unique index
guarantees at most one `PENDING` approval per `(report, kind)`.

The confirmation gate itself lives in the submit service: submitting —
manually or through an approved `SUBMIT_CLAIM` — refuses while any expense
lacks the employee's confirmation checkbox, and requesting the approval is
refused for the same reason. Human and agent paths cannot diverge.

## Concurrency model

Every report-content mutation (expense/receipt create-edit-delete, receipt
attach, expense confirmation flips, rename, manual submit, report delete)
and the agent-approval decision execute inside a transaction-scoped advisory
lock keyed by report id (`pg_advisory_xact_lock`,
`src/core/services/report-lock.ts`). Edit-vs-decision becomes mutual
exclusion: the edit commits first (its invalidation flips the approval, the
decision gets `409`), or the decision commits first (the edit sees a
non-DRAFT report and is refused). Validation and the status change run
inside the same locked transaction, so nothing validates a report state
other than the one it commits.

Lifecycle transitions are conditional writes
(`UPDATE ... WHERE status = ...`), so of any number of concurrent manager
approve/reject requests exactly one wins and the rest get a clear `409`;
the same applies to submit, delete, and reopen.

## Automation worker

```mermaid
sequenceDiagram
    participant A as Agent/Approval
    participant App as app (:3000)
    participant W as worker (Playwright)
    participant P as portal (:3001)

    A->>App: approval APPROVED (RUN_AUTOMATION)
    App->>App: AutomationRun QUEUED
    W->>App: POST /api/automation/claim (token)
    App->>App: atomic QUEUED->RUNNING, mints attemptId
    App-->>W: run payload (RUNNING, attemptId)
    W->>P: fill form, submit claim
    P-->>W: confirmation page (claims deduped by report)
    W->>App: POST /api/automation/:id/result (SUCCESS, screenshot, attemptId)
    App->>App: atomic: RUNNING + attemptId matches -> SUCCESS
```

The worker polls with a shared-secret header (`AUTOMATION_TOKEN`). Claims
are lease-based: a claim atomically moves a `QUEUED` run to `RUNNING` and
mints an `attemptId`; a run whose lease lapses (~10 min) is requeued and a
fresh attempt claims it. The result endpoint records the outcome in one
conditional update and rejects results from superseded or expired attempts
(`409`), so a crashed or replaced worker can never overwrite a recorded
result. Runs that cannot complete (e.g. portal down) are marked `FAILED`
with the error log, which the UI shows on the report page. Screenshots are
written to a shared volume and served through an authenticated app
endpoint. The portal persists claims atomically (temp file + rename) and
dedupes by report id; if its storage file is corrupt or unreadable it
pauses claim intake (`503`) until recovery instead of losing history.

## Receipts + OCR

Uploads stream to the `receipts` Docker volume (files never in git or the
DB); DB rows store `storedPath`, size, mime. The **Viber LLM is text-only**
(see `docs/viber-probe.md`), so OCR runs server-side with tesseract.js.
The OCR is layout-aware and runs two passes: a block pass (PSM 6) and a
sparse pass (PSM 11); word bounding boxes are merged sparse-first and
reconstructed into visual lines (top-to-bottom reading order, column gaps
preserved) so table rows — especially the price column — survive, and the
structured text is stored in `Receipt.ocrText`. The agent's
`get_receipt_text` tool reads that text (one receipt or all of them) and
structures it (merchant, lines, totals) through the LLM. A receipt attaches
to any number of an expense report's expenses through the
`ReceiptExpenseLink` join table, whose compound foreign keys pin receipt,
expense and link to the same report (see `docs/er.md`); the agent's write
tools are scoped to the current report.

## Persistence rules

- Migrations are committed and applied by the app entrypoint on boot.
- Seeding is idempotent (`upsert`) and safe to re-run.
- Volumes: `pgdata` (DB), `receipts` (files), `portaldata` (portal claims),
  `screenshots` (run evidence). `scripts/persistence.ps1` proves users,
  policies, a report and a receipt file survive `down`/`up`.

## Production vs dev images

One multi-stage Dockerfile: `deps` → `dev` (source + dev deps; used by the
`test` service and for live editing) → `build` (`next build`) → `runner`
(standalone server, migrations + seed, OCR language data baked in, no
runtime network downloads).
