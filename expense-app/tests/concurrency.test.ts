import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import { BASE_URL, login, fetchT } from "./helpers";
import { createApproval, decideApproval } from "@/core/services/approvals";
import { createExpense } from "@/core/services/expenses";
import { submitReport, deleteReport, decideReport } from "@/core/services/reports";
import { claimNextRun, requeueStaleRuns } from "@/core/services/automation";
import type { SessionUser } from "@/core/http";

const prisma = new PrismaClient();
let alex: string;
let sam: string;
let alexUser: SessionUser;
let samUser: SessionUser;

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  sam = await login("sam@demo.dev");
  const u = await prisma.user.findUniqueOrThrow({ where: { email: "alex@demo.dev" } });
  alexUser = { id: u.id, email: u.email, name: u.name, role: u.role };
  const m = await prisma.user.findUniqueOrThrow({ where: { email: "sam@demo.dev" } });
  samUser = { id: m.id, email: m.email, name: m.name, role: m.role };
});

afterAll(async () => {
  await prisma.$disconnect();
});

type ApiRes = { status: number; body: any };

async function api(method: string, path: string, cookie: string, json?: unknown): Promise<ApiRes> {
  const res = await fetchT(`${BASE_URL}${path}`, {
    method,
    headers: {
      Cookie: cookie,
      ...(json ? { "Content-Type": "application/json" } : {}),
    },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function draftWithExpense(title: string): Promise<string> {
  const report = await prisma.expenseReport.create({
    data: { employeeId: alexUser.id, title },
  });
  await prisma.expense.create({
    data: {
      reportId: report.id,
      date: new Date("2026-12-01"),
      merchant: "Lunch",
      category: "MEALS",
      amount: new Prisma.Decimal("20.00"),
      // Submitting (and requesting submission approval) requires every
      // expense to be confirmed; these tests exercise other rules.
      confirmedAt: new Date(),
    },
  });
  return report.id;
}

async function approvedReport(title: string): Promise<string> {
  const reportId = await draftWithExpense(title);
  expect((await api("POST", `/api/reports/${reportId}/submit`, alex)).status).toBe(200);
  expect(
    (await api("POST", `/api/reports/${reportId}/decision`, sam, { decision: "APPROVED" })).status,
  ).toBe(200);
  return reportId;
}

// Tests in this file leave QUEUED runs behind (each test's data is isolated,
// but claimNextRun claims the oldest QUEUED run globally), and RUNNING runs
// from previous suite executions go stale over time (the isolated Postgres
// volume persists). Requeue stale leases first, then drain, so every
// claim-dependent test starts from a deterministic state.
async function drainQueue() {
  await requeueStaleRuns();
  await prisma.automationRun.deleteMany({ where: { status: "QUEUED" } });
}

describe("approval concurrency", () => {
  it("concurrent decisions execute the side effect exactly once (RUN_AUTOMATION)", async () => {
    const reportId = await approvedReport("Concurrent automation approval");
    const approval = await createApproval(alexUser, reportId, "RUN_AUTOMATION", null);

    const results = await Promise.allSettled([
      decideApproval(alexUser, approval.id, "APPROVED"),
      decideApproval(alexUser, approval.id, "APPROVED"),
      decideApproval(alexUser, approval.id, "APPROVED"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(2);
    for (const r of rejected as PromiseRejectedResult[]) {
      expect(String(r.reason)).toMatch(/not PENDING/);
    }

    const runs = await prisma.automationRun.findMany({ where: { approvalId: approval.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("QUEUED");

    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe("EXECUTED");
  });

  it("concurrent decisions submit the report exactly once (SUBMIT_CLAIM)", async () => {
    const reportId = await draftWithExpense("Concurrent submit approval");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    const results = await Promise.allSettled([
      decideApproval(alexUser, approval.id, "APPROVED"),
      decideApproval(alexUser, approval.id, "APPROVED"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
    expect(report.submittedAt).not.toBeNull();
  });

  it("concurrent approval requests yield a single PENDING request", async () => {
    const reportId = await approvedReport("Concurrent approval request");
    const requests = await Promise.all([
      createApproval(alexUser, reportId, "RUN_AUTOMATION", null),
      createApproval(alexUser, reportId, "RUN_AUTOMATION", null),
      createApproval(alexUser, reportId, "RUN_AUTOMATION", null),
    ]);
    expect(new Set(requests.map((r) => r.id)).size).toBe(1);
    const pending = await prisma.approvalRequest.findMany({
      where: { reportId, kind: "RUN_AUTOMATION", status: "PENDING" },
    });
    expect(pending).toHaveLength(1);
  });
});

describe("decision atomicity (crash gap)", () => {
  it("a failed execution rolls the approval back to PENDING and can be retried", async () => {
    const reportId = await draftWithExpense("Crash gap rollback");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    // Sabotage execution without touching the approval or its snapshot hash
    // (the hash does not cover policy rules): a blocking rule added after the
    // approval was requested makes submission fail inside the decision
    // transaction, simulating a failure mid-execution.
    const rule = await prisma.policyRule.create({
      data: {
        name: `Sabotage cap ${randomUUID()}`,
        ruleType: "PER_EXPENSE_CAP",
        category: "MEALS",
        limitAmount: new Prisma.Decimal("10.00"),
        severity: "BLOCK",
        active: true,
      },
    });
    // The rule is not covered by the snapshot hash but poisons every later
    // submission — always remove it, even when assertions fail.
    try {
      await expect(decideApproval(alexUser, approval.id, "APPROVED")).rejects.toThrow(
        /Policy violations block submission/,
      );

      const afterFailure = await prisma.approvalRequest.findUniqueOrThrow({
        where: { id: approval.id },
      });
      expect(afterFailure.status).toBe("PENDING");
    } finally {
      await prisma.policyRule.deleteMany({ where: { name: { startsWith: "Sabotage cap" } } });
    }

    // Remove the rule and retry: the approval is still usable.
    const retried = await decideApproval(alexUser, approval.id, "APPROVED");
    expect(retried.status).toBe("EXECUTED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
  });

  it("a concurrent report edit that bypassed invalidation is caught by the in-transaction snapshot re-check", async () => {
    const reportId = await draftWithExpense("Snapshot re-check");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    // Edit the report directly through the DB so no invalidation hook runs,
    // then decide: the decision transaction must re-hash and abort.
    await prisma.expense.create({
      data: {
        reportId,
        date: new Date("2026-12-02"),
        merchant: "Sneaky edit",
        category: "MEALS",
        amount: new Prisma.Decimal("99.00"),
      },
    });

    await expect(decideApproval(alexUser, approval.id, "APPROVED")).rejects.toThrow(
      /changed since this approval was requested/,
    );

    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe("INVALIDATED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("DRAFT");
  });

  it("an edit racing the decision is mutually excluded: edit commits first, decision invalidated", async () => {
    const reportId = await draftWithExpense("Overlap edit wins");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    // Hold the report's advisory lock so both the edit and the decision queue
    // behind it. The edit is queued first, so it commits before the decision
    // claims the approval. Nothing is awaited inside the lock transaction:
    // the services need the lock released to run at all.
    let editOutcome: Promise<{ ok: boolean; merchant?: string }>;
    let decision: Promise<unknown>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      editOutcome = createExpense(alexUser, reportId, {
        date: "2026-12-03",
        merchant: "Racing edit",
        category: "MEALS",
        amount: "41.00",
      }).then(
        (e) => ({ ok: true, merchant: e.merchant }),
        () => ({ ok: false }),
      );
      // Queue the edit first deterministically: give it time to register its
      // lock request before the decision starts.
      await new Promise((r) => setTimeout(r, 100));
      decision = decideApproval(alexUser, approval.id, "APPROVED").then(
        () => null,
        (e) => e,
      );
      // Let both queue on the advisory lock, then release it.
      await new Promise((r) => setTimeout(r, 200));
    });

    // The edit acquired the lock first and must have succeeded.
    const edit = await editOutcome!;
    expect(edit.ok).toBe(true);
    expect(edit.merchant).toBe("Racing edit");
    // The decision then claimed an already-invalidated approval.
    const decisionError = await decision!;

    expect(String(decisionError)).toMatch(/not PENDING/);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe("INVALIDATED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("DRAFT");
    const expenses = await prisma.expense.findMany({ where: { reportId } });
    expect(expenses).toHaveLength(2);
  });

  it("an edit racing the decision is mutually excluded: decision commits first, edit refused", async () => {
    const reportId = await draftWithExpense("Overlap decision wins");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    // Hold the report's advisory lock and queue the DECISION first, the edit
    // second: the decision acquires the lock when it is released and executes
    // (the approval is still PENDING), and the edit only proceeds after the
    // decision has committed — and must be refused because the report is no
    // longer DRAFT.
    let editOutcome: Promise<{ status: "ok" | "error"; detail: string }>;
    let decision: Promise<unknown>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      decision = decideApproval(alexUser, approval.id, "APPROVED").then(
        () => null,
        (e) => e,
      );
      // Give the decision time to register its lock request before the edit.
      await new Promise((r) => setTimeout(r, 100));
      editOutcome = createExpense(alexUser, reportId, {
        date: "2026-12-03",
        merchant: "Too late",
        category: "MEALS",
        amount: "41.00",
      }).then(
        () => ({ status: "ok" as const, detail: "" }),
        (e) => ({ status: "error" as const, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const decisionError = await decision!;
    const edit = await editOutcome!;

    expect(decisionError).toBeNull();
    expect(edit.status).toBe("error");
    expect(edit.detail).toMatch(/only DRAFT reports can be changed|SUBMITTED/);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe("EXECUTED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
    const expenses = await prisma.expense.findMany({ where: { reportId } });
    expect(expenses).toHaveLength(1);
  });
});

describe("manual submission under the report lock", () => {
  it("a manual submit validates the state it commits: an edit that queued first is included", async () => {
    const reportId = await draftWithExpense("Submit validates final state");

    // The edit queues on the report lock first and adds a $500 lodging
    // expense (blocks under the seeded per-day cap). The manual submit only
    // proceeds after the edit commits, so its validation must see the new
    // expense and refuse — it can never submit the pre-edit state it
    // validated against a post-edit report.
    let submitOutcome: Promise<{ ok: boolean; detail: string }>;
    let editOutcome: Promise<{ ok: boolean; merchant?: string }>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      editOutcome = createExpense(alexUser, reportId, {
        date: "2026-12-03",
        merchant: "Big lodging",
        category: "LODGING",
        amount: "500.00",
      }).then(
        (e) => ({ ok: true, merchant: e.merchant }),
        () => ({ ok: false }),
      );
      await new Promise((r) => setTimeout(r, 100));
      submitOutcome = submitReport(alexUser, reportId).then(
        () => ({ ok: true, detail: "" }),
        (e) => ({ ok: false, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const edit = await editOutcome!;
    const submit = await submitOutcome!;

    expect(edit.ok).toBe(true);
    expect(edit.merchant).toBe("Big lodging");
    expect(submit.ok).toBe(false);
    expect(submit.detail).toMatch(/Policy violations block submission/);
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("DRAFT");
  });

  it("a manual submit is mutually excluded from a racing edit: submit commits first, edit refused", async () => {
    const reportId = await draftWithExpense("Submit beats edit");

    let submitOutcome: Promise<{ ok: boolean }>;
    let editOutcome: Promise<{ status: "ok" | "error"; detail: string }>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      submitOutcome = submitReport(alexUser, reportId).then(
        () => ({ ok: true }),
        () => ({ ok: false }),
      );
      await new Promise((r) => setTimeout(r, 100));
      editOutcome = createExpense(alexUser, reportId, {
        date: "2026-12-03",
        merchant: "Too late",
        category: "MEALS",
        amount: "41.00",
      }).then(
        () => ({ status: "ok" as const, detail: "" }),
        (e) => ({ status: "error" as const, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const submit = await submitOutcome!;
    const edit = await editOutcome!;

    expect(submit.ok).toBe(true);
    expect(edit.status).toBe("error");
    expect(edit.detail).toMatch(/only DRAFT reports can be changed|SUBMITTED/);
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
    const expenses = await prisma.expense.findMany({ where: { reportId } });
    expect(expenses).toHaveLength(1);
  });

  it("a manual submit racing the decision is consistent: submit commits first, decision invalidated", async () => {
    const reportId = await draftWithExpense("Submit beats decision");
    const approval = await createApproval(alexUser, reportId, "SUBMIT_CLAIM", null);

    // The manual submit queues first: when it commits, the report is
    // SUBMITTED and the approval's submit execution can no longer run. The
    // decision must end the approval INVALIDATED, not leave it stuck PENDING.
    let submitOutcome: Promise<{ ok: boolean }>;
    let decision: Promise<unknown>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      submitOutcome = submitReport(alexUser, reportId).then(
        () => ({ ok: true }),
        () => ({ ok: false }),
      );
      await new Promise((r) => setTimeout(r, 100));
      decision = decideApproval(alexUser, approval.id, "APPROVED").then(
        () => null,
        (e) => e,
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const submit = await submitOutcome!;
    const decisionError = await decision!;

    expect(submit.ok).toBe(true);
    expect(String(decisionError)).toMatch(/not PENDING|can be submitted|Cannot change report/);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(row.status).toBe("INVALIDATED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
  });
});

describe("report lifecycle races", () => {
  it("delete versus submit: the delete wins and the submit loses with a clear conflict, no records resurrected", async () => {
    const reportId = await draftWithExpense("Delete beats submit");

    // The delete queues on the report lock first. The submit only runs after
    // the report is gone and must lose with a clear conflict — it can never
    // re-create or resubmit anything.
    let deleteOutcome: Promise<{ ok: boolean; detail: string }>;
    let submitOutcome: Promise<{ ok: boolean; detail: string }>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      deleteOutcome = deleteReport(alexUser, reportId).then(
        () => ({ ok: true, detail: "" }),
        (e) => ({ ok: false, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 100));
      submitOutcome = submitReport(alexUser, reportId).then(
        () => ({ ok: true, detail: "" }),
        (e) => ({ ok: false, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const deleted = await deleteOutcome!;
    const submit = await submitOutcome!;

    expect(deleted.ok).toBe(true);
    expect(submit.ok).toBe(false);
    expect(submit.detail).toMatch(/Report not found/);
    const gone = await prisma.expenseReport.findUnique({ where: { id: reportId } });
    expect(gone).toBeNull();
    expect(await prisma.expense.count({ where: { reportId } })).toBe(0);
    expect(await prisma.approvalRequest.count({ where: { reportId } })).toBe(0);
  });

  it("delete versus submit: the submit wins and the delete loses with a clear conflict, no records lost", async () => {
    const reportId = await draftWithExpense("Submit beats delete");

    // The submit queues on the report lock first. The delete only runs after
    // the report is SUBMITTED and must be refused — no records may be lost.
    let submitOutcome: Promise<{ ok: boolean }>;
    let deleteOutcome: Promise<{ ok: boolean; detail: string }>;
    await prisma.$transaction(async (lockTx) => {
      await lockTx.$queryRaw`
        WITH lock_cte AS (
          SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
        )
        SELECT 1 AS locked FROM lock_cte
      `;
      submitOutcome = submitReport(alexUser, reportId).then(
        () => ({ ok: true }),
        () => ({ ok: false }),
      );
      await new Promise((r) => setTimeout(r, 100));
      deleteOutcome = deleteReport(alexUser, reportId).then(
        () => ({ ok: true, detail: "" }),
        (e) => ({ ok: false, detail: String(e) }),
      );
      await new Promise((r) => setTimeout(r, 200));
    });

    const submit = await submitOutcome!;
    const deleted = await deleteOutcome!;

    expect(submit.ok).toBe(true);
    expect(deleted.ok).toBe(false);
    expect(deleted.detail).toMatch(/only DRAFT reports can be changed/);
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(report.status).toBe("SUBMITTED");
    expect(await prisma.expense.count({ where: { reportId } })).toBe(1);
  });

  it("concurrent approve and reject: exactly one decision wins, the loser gets a clear conflict, no records lost", async () => {
    const reportId = await draftWithExpense("Approve vs reject");
    expect((await submitReport(alexUser, reportId)).status).toBe("SUBMITTED");

    const results = await Promise.allSettled([
      decideReport(samUser, reportId, "APPROVED", null),
      decideReport(samUser, reportId, "REJECTED", "Not within policy"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const loser = (results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason;
    expect(String(loser)).toMatch(/a decision was already made/);

    // Exactly one decision was recorded and nothing was lost.
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(["APPROVED", "REJECTED"]).toContain(report.status);
    expect(report.decidedById).toBe(samUser.id);
    expect(report.decidedAt).not.toBeNull();
    expect(await prisma.expense.count({ where: { reportId } })).toBe(1);
  });
});

describe("run claiming and crash recovery", () => {
  it("two claimers never receive the same run, and every claim carries a unique attempt", async () => {
    await drainQueue();
    const reportIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      reportIds.push(await draftWithExpense(`Claim race ${i}`));
    }
    for (const reportId of reportIds) {
      await prisma.automationRun.create({ data: { reportId, status: "QUEUED" } });
    }

    const claims = await Promise.all([
      claimNextRun(),
      claimNextRun(),
      claimNextRun(),
      claimNextRun(),
      claimNextRun(),
    ]);

    const claimed = claims.filter(Boolean);
    expect(claimed).toHaveLength(4);
    const ids = claimed.map((c) => c!.id);
    expect(new Set(ids).size).toBe(ids.length);
    const attemptIds = claimed.map((c) => c!.attemptId);
    expect(new Set(attemptIds).size).toBe(attemptIds.length);
    for (const id of ids) {
      const row = await prisma.automationRun.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe("RUNNING");
      expect(row.attemptId).toBeTruthy();
    }
  });

  it("a run claimed by a crashed worker is requeued after the lease expires", async () => {
    const reportId = await draftWithExpense("Crashed worker recovery");
    const run = await prisma.automationRun.create({
      data: { reportId, status: "RUNNING", attemptId: randomUUID() },
    });
    await prisma.$executeRaw`
      UPDATE "AutomationRun" SET "updatedAt" = now() - interval '15 minutes'
      WHERE id = ${run.id}`;

    await requeueStaleRuns();

    const row = await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("QUEUED");
    expect(row.attemptId).toBeNull();
  });

  it("runs still inside their lease are not requeued", async () => {
    const reportId = await draftWithExpense("Fresh lease");
    const run = await prisma.automationRun.create({
      data: { reportId, status: "RUNNING", attemptId: randomUUID() },
    });

    await requeueStaleRuns();

    const row = await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("RUNNING");
    expect(row.attemptId).not.toBeNull();
  });
});

describe("result recording", () => {
  it("a result is recorded atomically: concurrent posts record once, first write wins", async () => {
    await drainQueue();
    const reportId = await draftWithExpense("Atomic result");
    const run = await prisma.automationRun.create({
      data: { reportId, status: "QUEUED" },
    });
    const claim = await claimNextRun();
    expect(claim!.id).toBe(run.id);

    const post = (log: string) =>
      fetch(`${BASE_URL}/api/automation/${run.id}/result`, {
        method: "POST",
        headers: {
          "x-automation-token": process.env.AUTOMATION_TOKEN ?? "dev-automation-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "SUCCESS", log, attemptId: claim!.attemptId }),
      });

    const [a, b] = await Promise.all([post("first result"), post("second result")]);
    // Exactly one post records the result; the loser is rejected clearly.
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 200 ? b : a;
    expect(await loser.json()).toMatchObject({
      error: expect.stringMatching(/already recorded/),
    });

    // The recorded row is terminal, consistent, and matches the winning post.
    const row = await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("SUCCESS");
    expect(["first result", "second result"]).toContain(row.log);
    const winnerBody = await (a.status === 200 ? a : b).json();
    expect(winnerBody).toMatchObject({ status: "SUCCESS", log: row.log });
  });

  it("a result from an expired attempt (run requeued) is rejected", async () => {
    await drainQueue();
    const reportId = await draftWithExpense("Expired attempt result");
    const run = await prisma.automationRun.create({
      data: { reportId, status: "QUEUED" },
    });
    const claim = await claimNextRun();

    // The worker dies: lease expires, the run is requeued and its attempt
    // identity is cleared. The zombie worker's result must be refused.
    await prisma.$executeRaw`
      UPDATE "AutomationRun" SET "updatedAt" = now() - interval '15 minutes'
      WHERE id = ${run.id}`;
    await requeueStaleRuns();

    const res = await fetchT(`${BASE_URL}/api/automation/${run.id}/result`, {
      method: "POST",
      headers: {
        "x-automation-token": process.env.AUTOMATION_TOKEN ?? "dev-automation-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: "SUCCESS",
        log: "zombie worker reporting",
        attemptId: claim!.attemptId,
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/attempt expired/),
    });
  });

  it("a result from a superseded attempt (run re-claimed) is rejected", async () => {
    await drainQueue();
    const reportId = await draftWithExpense("Superseded attempt result");
    const run = await prisma.automationRun.create({
      data: { reportId, status: "QUEUED" },
    });
    const first = await claimNextRun();
    expect(first!.id).toBe(run.id);

    // Simulate a crashed attempt: expire + requeue, then a second claim takes
    // over with a new attempt identity.
    await prisma.$executeRaw`
      UPDATE "AutomationRun" SET "updatedAt" = now() - interval '15 minutes'
      WHERE id = ${run.id}`;
    await requeueStaleRuns();
    const second = await claimNextRun();
    expect(second!.id).toBe(run.id);
    expect(second!.attemptId).not.toBe(first!.attemptId);

    // The first (dead) attempt finally reports: refused, run untouched.
    const res = await fetchT(`${BASE_URL}/api/automation/${run.id}/result`, {
      method: "POST",
      headers: {
        "x-automation-token": process.env.AUTOMATION_TOKEN ?? "dev-automation-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status: "FAILED",
        log: "late result from the dead attempt",
        attemptId: first!.attemptId,
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/stale attempt/),
    });
    const row = await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("RUNNING");
    expect(row.attemptId).toBe(second!.attemptId);
  });
});

describe("portal claim idempotency", () => {
  it("the portal accepts a claim for a report exactly once", async () => {
    const portal = process.env.PORTAL_URL ?? "http://portal:3001";
    const reportId = `conc-${randomUUID()}`;
    const post = (title: string) =>
      fetch(`${portal}/api/claims`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          reportId,
          employeeName: "Alex Employee",
          title,
          total: "5.00",
          itemCount: "1",
        }).toString(),
        redirect: "manual",
      });

    const first = await post("first attempt");
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toContain("submitted=first%20attempt");

    const second = await post("second attempt");
    expect(second.status).toBe(303);
    expect(second.headers.get("location")).toContain("duplicate=1");

    const claims = await (await fetchT(`${portal}/api/claims`)).json();
    const mine = claims.filter((c: { reportId: string }) => c.reportId === reportId);
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toBe("first attempt");

    const confirmationPage = await (
      await fetchT(`${portal}${second.headers.get("location")}`)
    ).text();
    expect(confirmationPage).toContain("no duplicate created");
  });

  it("concurrent duplicate claims still produce exactly one claim", async () => {
    const portal = process.env.PORTAL_URL ?? "http://portal:3001";
    const reportId = `conc-${randomUUID()}`;
    const post = (n: number) =>
      fetch(`${portal}/api/claims`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          reportId,
          employeeName: "Alex Employee",
          title: `race ${n}`,
          total: "5.00",
          itemCount: "1",
        }).toString(),
        redirect: "manual",
      });

    const responses = await Promise.all([post(1), post(2), post(3), post(4), post(5)]);
    for (const r of responses) expect(r.status).toBe(303);

    const claims = await (await fetchT(`${portal}/api/claims`)).json();
    const mine = claims.filter((c: { reportId: string }) => c.reportId === reportId);
    expect(mine).toHaveLength(1);
  });
});
