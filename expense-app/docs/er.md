# Entity-relationship diagram

```mermaid
erDiagram
    User {
        string id PK
        string email UK
        string name
        enum role "EMPLOYEE | MANAGER"
    }

    ExpenseReport {
        string id PK
        string employeeId FK
        string title
        enum status "DRAFT | SUBMITTED | APPROVED | REJECTED"
        string decidedById FK "nullable; set by manager decisions"
        string decisionNote "nullable; required on REJECT (app level)"
        datetime submittedAt "nullable"
        datetime decidedAt "nullable"
    }

    Expense {
        string id PK
        string reportId FK
        date date
        string merchant
        enum category
        decimal amount "Decimal(10,2), exact"
        string currency
        string description "nullable"
        datetime confirmedAt "nullable; employee confirmation checkbox"
    }

    Receipt {
        string id PK
        string reportId FK
        string storedPath "file on volume"
        string ocrText "tesseract.js output"
        int sizeBytes
        string mimeType
    }

    ReceiptExpenseLink {
        string receiptId PK, FK "composite FK (receiptId, reportId)"
        string expenseId PK, FK "composite FK (expenseId, reportId)"
        string reportId FK "pins receipt, expense and link to one report"
    }

    PolicyRule {
        string id PK
        string name UK
        enum ruleType "PER_EXPENSE_CAP | PER_DAY_CAP | RECEIPT_REQUIRED_ABOVE"
        enum category "nullable"
        decimal limitAmount
        enum severity "BLOCK | WARN"
        boolean active
    }

    ApprovalRequest {
        string id PK
        string reportId FK
        string threadId "nullable reference to the requesting agent thread — stored id only, no enforced FK"
        enum kind "SUBMIT_CLAIM | RUN_AUTOMATION"
        enum status "PENDING | APPROVED | EXECUTED | REJECTED | INVALIDATED"
        string stateHash "mutation invalidation"
        json payload
    }

    AgentThread {
        string id PK
        string reportId FK
        string userId FK
    }

    AgentMessage {
        string id PK
        string threadId FK
        enum role "USER | ASSISTANT | TOOL | SYSTEM"
        string content
        json meta
    }

    AutomationRun {
        string id PK
        string reportId FK
        string approvalId FK "nullable"
        enum status "QUEUED | RUNNING | SUCCESS | FAILED"
        string attemptId "current lease claim; cleared on requeue"
        string log
        string screenshotPath
    }

    User ||--o{ ExpenseReport : owns
    User |o--o{ ExpenseReport : decides
    User ||--o{ AgentThread : chats
    ExpenseReport ||--o{ Expense : contains
    ExpenseReport ||--o{ Receipt : attaches
    Receipt ||--o{ ReceiptExpenseLink : covers
    Expense ||--o{ ReceiptExpenseLink : "backed by"
    ExpenseReport ||--o{ ApprovalRequest : gated
    ExpenseReport ||--o{ AgentThread : discussed
    ExpenseReport ||--o{ AutomationRun : reimbursed
    ApprovalRequest |o--o{ AutomationRun : authorized
    AgentThread ||--o{ AgentMessage : logs
```

Integrity notes:

- A receipt is evidence for zero or more expenses of the same report through
  the `ReceiptExpenseLink` join table (many-to-many). The link carries the
  report's id and two compound foreign keys —
  `ReceiptExpenseLink(receiptId, reportId) → Receipt(id, reportId)` and
  `ReceiptExpenseLink(expenseId, reportId) → Expense(id, reportId)`, both
  backed by `@@unique([id, reportId])` on Receipt and Expense — so receipt,
  expense and link are pinned to one shared report: a cross-report link
  cannot exist even with direct DB writes. Deletion cascades in both
  directions (deleting an expense or receipt removes its links; the other
  side survives).
- Nullable FKs: `AutomationRun.approvalId` (also `ON DELETE SET NULL`) and
  `ExpenseReport.decidedById`. `ApprovalRequest.threadId` is deliberately
  NOT a foreign key: it is a plain nullable string holding the requesting
  agent thread's id, with no enforced constraint (no cascade, no integrity
  guarantee if a thread is deleted) — the approval-request creation path
  writes it, nothing else reads it structurally.
- Nullable decision fields on `ExpenseReport` (`decidedById`, `decisionNote`,
  `decidedAt`): DRAFT and SUBMITTED reports have no decision yet; reopening a
  REJECTED report clears them. `decisionNote` is required at the app level
  only when rejecting.
- Partial unique index on `ApprovalRequest(reportId, kind) WHERE status =
  'PENDING'` — one live approval per report per kind.
- `stateHash` covers the report's content state only: title, every expense
  ordered by id (category, amount, date, description, linked receipt ids,
  confirmed flag) and the ids of unattached receipts. It deliberately
  excludes report status, totals and policy verdicts; the `payload` JSON
  stores the expense count. Any mutation re-hashes — including a
  confirmation checkbox flip, so unconfirming an expense invalidates a
  pending submission approval; `decideApproval` recomputes inside its
  transaction and mismatches mark the approval `INVALIDATED` (409 to the
  caller).
- Submission requires every expense to be confirmed (checkbox). The gate is
  enforced in the submit service itself, so the manual button and the
  agent's approved submission run through the identical check; requesting a
  SUBMIT_CLAIM approval is refused for the same reason.
- Report mutations and approval decisions serialize on a transaction-scoped
  advisory lock keyed by report id (`pg_advisory_xact_lock`); status
  transitions are conditional writes (`WHERE status = ...`), so exactly one
  of any number of concurrent submit/decide/delete requests wins.
- `AutomationRun.attemptId` is minted by each claim and required by the
  result endpoint; results from superseded or expired attempts are rejected.
- Amounts are PostgreSQL `Decimal(10,2)` and serialized as fixed 2-decimal
  strings; arithmetic uses `decimal.Decimal`, never floats.
