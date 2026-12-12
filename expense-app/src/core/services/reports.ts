import { prisma } from "@/db";
import { Prisma } from "@prisma/client";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";
import { assertTransition } from "@/core/domain/statuses";
import { evaluatePolicies, hasBlocking, type PolicyViolation } from "@/core/domain/policy-engine";
import { assertCanRead, assertCanEdit, assertStillDraft, getReportOr404, type ReportRecord } from "@/core/services/access";
import { removeReceiptFile } from "@/core/services/receipts";
import { serializeExpense } from "@/core/serialize";
import { invalidatePendingApprovals } from "@/core/services/invalidate-approvals";
import { withReportLock } from "@/core/services/report-lock";

export async function listReports(actor: SessionUser) {
  const where = actor.role === "MANAGER" ? {} : { employeeId: actor.id };
  return prisma.expenseReport.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      employee: { select: { name: true, email: true } },
      _count: { select: { expenses: true, receipts: true } },
    },
  });
}

export type ReportSummary = Awaited<ReturnType<typeof getReport>>;

export async function getReport(actor: SessionUser, id: string) {
  const report = await getReportOr404(id);
  assertCanRead(actor, report);
  const full = await prisma.expenseReport.findUniqueOrThrow({
    where: { id },
    include: {
      expenses: {
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        include: { _count: { select: { receipts: true } } },
      },
      receipts: {
        orderBy: { createdAt: "desc" },
        include: { expenseLinks: { include: { expense: { select: { id: true, merchant: true, amount: true } } } } },
      },
      approvals: { where: { status: "PENDING" } },
      automationRuns: { orderBy: { createdAt: "desc" } },
    },
  });
  const rules = await prisma.policyRule.findMany({ where: { active: true } });
  const violations: PolicyViolation[] = evaluatePolicies(
    full.expenses.map((e) => ({
      id: e.id,
      category: e.category,
      amount: new Prisma.Decimal(e.amount),
      date: e.date,
      receiptCount: e._count.receipts,
    })),
    rules,
  );
  return {
    ...full,
    expenses: full.expenses.map(serializeExpense),
    policyViolations: violations,
    hasBlockingViolations: hasBlocking(violations),
  };
}

export async function createReport(actor: SessionUser, input: { title: string }) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 200) {
    throw new HttpError(422, "Title is required (1-200 characters)");
  }
  return prisma.expenseReport.create({
    data: { employeeId: actor.id, title },
  });
}

export async function updateReport(actor: SessionUser, id: string, input: { title: string }) {
  const report = await getReportOr404(id);
  assertCanEdit(actor, report);
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 200) {
    throw new HttpError(422, "Title is required (1-200 characters)");
  }
  return withReportLock(id, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id } }));
    const updated = await tx.expenseReport.update({ where: { id }, data: { title } });
    await invalidatePendingApprovals(id, tx);
    return updated;
  });
}

export async function deleteReport(actor: SessionUser, id: string) {
  const report = await getReportOr404(id);
  assertCanEdit(actor, report);
  // Under the report lock with an in-transaction DRAFT re-check: a submit or
  // decision that queued ahead wins, and the delete is refused instead of
  // destroying a report that is no longer DRAFT.
  const storedPaths = await withReportLock(id, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id } }));
    // Listing receipt files inside the transaction: a concurrent upload that
    // commits before this transaction acquires the lock is included here, so
    // its file is removed too and nothing is left behind.
    const receipts = await tx.receipt.findMany({
      where: { reportId: id },
      select: { storedPath: true },
    });
    await tx.automationRun.deleteMany({ where: { reportId: id } });
    await tx.agentMessage.deleteMany({ where: { thread: { reportId: id } } });
    await tx.agentThread.deleteMany({ where: { reportId: id } });
    await tx.approvalRequest.deleteMany({ where: { reportId: id } });
    await tx.receipt.deleteMany({ where: { reportId: id } });
    await tx.expense.deleteMany({ where: { reportId: id } });
    await tx.expenseReport.delete({ where: { id } });
    return receipts.map((r) => r.storedPath);
  });
  for (const storedPath of storedPaths) {
    await removeReceiptFile(storedPath);
  }
}

// Validation and the status change run against the same client, inside the
// caller's transaction (or the report lock opened by submitReport below), so
// a report can never be submitted based on a state that then changes.
async function submitWithinTx(actor: SessionUser, id: string, db: Prisma.TransactionClient) {
  const report = await db.expenseReport.findUnique({ where: { id } });
  if (!report) throw new HttpError(404, "Report not found");
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can do that");
  }
  assertTransition(report.status, "SUBMITTED");

  const full = await db.expenseReport.findUniqueOrThrow({
    where: { id },
    include: { expenses: { include: { _count: { select: { receipts: true } } } } },
  });
  if (full.expenses.length === 0) {
    throw new HttpError(422, "Cannot submit an empty report; add at least one expense");
  }
  const rules = await db.policyRule.findMany({ where: { active: true } });
  const violations = evaluatePolicies(
    full.expenses.map((e) => ({
      id: e.id,
      category: e.category,
      amount: new Prisma.Decimal(e.amount),
      date: e.date,
      receiptCount: e._count.receipts,
    })),
    rules,
  );
  if (hasBlocking(violations)) {
    const detail = violations.filter((v) => v.severity === "BLOCK").map((v) => v.message).join("; ");
    throw new HttpError(422, `Policy violations block submission: ${detail}`);
  }
  // Employee sign-off, identical for the manual route and the agent's
  // approved submission: every expense needs the confirmation checkbox.
  const unconfirmed = full.expenses.filter((e) => !e.confirmedAt).length;
  if (unconfirmed > 0) {
    throw new HttpError(
      422,
      `${unconfirmed} expense(s) are not confirmed; check the confirmation box for every expense before submission`,
    );
  }
  // Conditional transition: the write itself only applies from DRAFT, so a
  // concurrent status change can never be overwritten (count 0 -> conflict).
  const updated = await db.expenseReport.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "SUBMITTED", submittedAt: new Date() },
  });
  if (updated.count === 0) {
    const fresh = await db.expenseReport.findUniqueOrThrow({ where: { id } });
    throw new HttpError(409, `Report is ${fresh.status}; only DRAFT reports can be submitted`);
  }
  return db.expenseReport.findUniqueOrThrow({ where: { id } });
}

export async function submitReport(
  actor: SessionUser,
  id: string,
  tx?: Prisma.TransactionClient,
) {
  // Called inside the decision transaction: that transaction already holds
  // the report lock.
  if (tx) return submitWithinTx(actor, id, tx);
  // Manual submission: validation and the status change happen under the
  // report lock, so no edit or decision can interleave between validating
  // the report and submitting it.
  return withReportLock(id, (locked) => submitWithinTx(actor, id, locked));
}

export async function reopenReport(actor: SessionUser, id: string) {
  const report = await getReportOr404(id);
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can reopen it");
  }
  // Conditional transition: only a REJECTED report can be reopened, so a
  // concurrent lifecycle change can never be overwritten (count 0 -> conflict).
  const updated = await prisma.expenseReport.updateMany({
    where: { id, status: "REJECTED" },
    data: { status: "DRAFT", decidedById: null, decisionNote: null, decidedAt: null },
  });
  if (updated.count === 0) {
    const fresh = await getReportOr404(id);
    throw new HttpError(409, `Report is ${fresh.status}; only REJECTED reports can be reopened`);
  }
  return prisma.expenseReport.findUniqueOrThrow({ where: { id } });
}

export async function decideReport(
  actor: SessionUser,
  id: string,
  decision: "APPROVED" | "REJECTED",
  note: string | null,
) {
  if (actor.role !== "MANAGER") {
    throw new HttpError(403, "Only managers can decide reports");
  }
  if (decision === "REJECTED" && (!note || !note.trim())) {
    throw new HttpError(422, "A rejection note is required");
  }
  // Conditional transition: only a SUBMITTED report can be decided, so of any
  // number of concurrent approve/reject requests exactly one wins and the
  // rest get a conflict — a decision can never be overwritten or doubled.
  const updated = await prisma.expenseReport.updateMany({
    where: { id, status: "SUBMITTED" },
    data: {
      status: decision,
      decidedById: actor.id,
      decisionNote: note?.trim() ?? null,
      decidedAt: new Date(),
    },
  });
  if (updated.count === 0) {
    const fresh = await getReportOr404(id);
    throw new HttpError(409, `Report is ${fresh.status}; a decision was already made`);
  }
  return prisma.expenseReport.findUniqueOrThrow({ where: { id } });
}
