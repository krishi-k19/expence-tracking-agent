import { createHash } from "crypto";
import { prisma } from "@/db";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";
import type { ApprovalKind } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { getReportOr404 } from "@/core/services/access";
import { lockReport } from "@/core/services/report-lock";
import { submitReport } from "@/core/services/reports";

export async function computeReportStateHash(
  reportId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<string> {
  const report = await client.expenseReport.findUniqueOrThrow({
    where: { id: reportId },
    include: {
      expenses: {
        orderBy: { id: "asc" },
        include: { receipts: { orderBy: { receiptId: "asc" }, select: { receiptId: true } } },
      },
      receipts: {
        orderBy: { id: "asc" },
        select: { id: true, expenseLinks: { select: { expenseId: true } } },
      },
    },
  });
  const canonical = JSON.stringify({
    title: report.title,
    expenses: report.expenses.map((e) => ({
      id: e.id,
      category: e.category,
      amount: e.amount.toFixed(2),
      date: e.date.toISOString().slice(0, 10),
      description: e.description,
      receiptIds: e.receipts.map((l) => l.receiptId),
      confirmed: e.confirmedAt !== null,
    })),
    unattachedReceiptIds: report.receipts.filter((r) => r.expenseLinks.length === 0).map((r) => r.id),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// Thrown when the in-transaction snapshot re-check fails; the transaction
// rolls the approval back to PENDING and the caller marks it INVALIDATED.
class StaleApprovalError extends HttpError {}

async function assertApprovalPrerequisites(
  actor: SessionUser,
  reportId: string,
  kind: ApprovalKind,
) {
  const report = await getReportOr404(reportId);
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can request approvals");
  }
  const full = await prisma.expenseReport.findUniqueOrThrow({
    where: { id: reportId },
    include: { expenses: true },
  });
  if (kind === "SUBMIT_CLAIM") {
    if (full.status !== "DRAFT") {
      throw new HttpError(409, `Report is ${full.status}; only DRAFT reports can be submitted`);
    }
    if (full.expenses.length === 0) {
      throw new HttpError(422, "Cannot submit an empty report; add at least one expense");
    }
    // Same gate as the manual submit button: the agent may only request
    // submission approval once every expense carries the employee's
    // confirmation checkbox.
    if (full.expenses.some((e) => !e.confirmedAt)) {
      const unconfirmed = full.expenses.filter((e) => !e.confirmedAt).length;
      throw new HttpError(
        422,
        `${unconfirmed} expense(s) are not confirmed; check the confirmation box for every expense before requesting submission approval`,
      );
    }
  } else if (kind === "RUN_AUTOMATION") {
    if (full.status !== "APPROVED") {
      throw new HttpError(409, `Report is ${full.status}; automation runs only on APPROVED reports`);
    }
  }
  return full;
}

export async function createApproval(
  actor: SessionUser,
  reportId: string,
  kind: ApprovalKind,
  threadId: string | null,
) {
  const full = await assertApprovalPrerequisites(actor, reportId, kind);
  const existing = await prisma.approvalRequest.findFirst({
    where: { reportId, kind, status: "PENDING" },
  });
  if (existing) return existing;
  const stateHash = await computeReportStateHash(reportId);
  try {
    return await prisma.approvalRequest.create({
      data: {
        reportId,
        threadId,
        kind,
        status: "PENDING",
        stateHash,
        payload: { expenseCount: full.expenses.length },
      },
    });
  } catch (e) {
    const raced = await prisma.approvalRequest.findFirst({
      where: { reportId, kind, status: "PENDING" },
    });
    if (raced) return raced;
    throw e;
  }
}

export async function decideApproval(
  actor: SessionUser,
  approvalId: string,
  decision: "APPROVED" | "REJECTED",
) {
  const approval = await prisma.approvalRequest.findUnique({ where: { id: approvalId } });
  if (!approval) throw new HttpError(404, "Approval request not found");
  const report = await getReportOr404(approval.reportId);
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can decide agent approvals");
  }
  if (approval.status !== "PENDING") {
    throw new HttpError(409, `Approval request is ${approval.status}, not PENDING`);
  }

  if (decision === "REJECTED") {
    // Single-statement transition: atomic, no side effects to pair it with.
    const claimed = await prisma.approvalRequest.updateMany({
      where: { id: approvalId, status: "PENDING" },
      data: { status: "REJECTED" },
    });
    if (claimed.count === 0) {
      const fresh = await prisma.approvalRequest.findUniqueOrThrow({
        where: { id: approvalId },
      });
      throw new HttpError(409, `Approval request is ${fresh.status}, not PENDING`);
    }
    return prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
  }

  try {
    return await runDecisionTransaction(approval, actor);
  } catch (e) {
    if (e instanceof StaleApprovalError) {
      // Transaction rolled back: the approval is PENDING again. Record the
      // invalidation outside the transaction so the UI reflects why.
      await prisma.approvalRequest.updateMany({
        where: { id: approvalId, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    }
    throw e;
  }
}

// Serializable isolation + bounded retry: a report edit that commits while
// the decision is executing (after the in-transaction snapshot re-check read
// the report) creates a read-write conflict, so PostgreSQL aborts the commit
// (P2034) instead of letting the approval execute against a half-updated
// report. The retry re-runs the whole transaction, where the re-hash then
// sees the edit and invalidates. No interleaving can execute the approval
// against a state other than the one that was validated.
async function runDecisionTransaction(
  approval: { id: string; reportId: string; kind: string; stateHash: string },
  actor: SessionUser,
) {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          // Serialize against report mutations: edits block on this lock
          // until the decision commits (or are refused afterwards), and the
          // decision cannot start executing while an edit is in-flight.
          await lockReport(tx, approval.reportId);
          const claimed = await tx.approvalRequest.updateMany({
            where: { id: approval.id, status: "PENDING" },
            data: { status: "APPROVED" },
          });
          if (claimed.count === 0) {
            const fresh = await tx.approvalRequest.findUniqueOrThrow({
              where: { id: approval.id },
            });
            throw new HttpError(409, `Approval request is ${fresh.status}, not PENDING`);
          }
          const currentHash = await computeReportStateHash(approval.reportId, tx);
          if (currentHash !== approval.stateHash) {
            throw new StaleApprovalError(
              409,
              "The report changed since this approval was requested; request a new one",
            );
          }
          if (approval.kind === "SUBMIT_CLAIM") {
            try {
              await submitReport(actor, approval.reportId, tx);
            } catch (e) {
              // A manual submission won the race and committed first: the
              // report is no longer DRAFT, so this approval is obsolete.
              if (e instanceof HttpError && e.status === 409) {
                throw new StaleApprovalError(e.status, e.message);
              }
              throw e;
            }
          } else {
            await tx.automationRun.create({
              data: { reportId: approval.reportId, approvalId: approval.id, status: "QUEUED" },
            });
          }
          return tx.approvalRequest.update({
            where: { id: approval.id },
            data: { status: "EXECUTED" },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (e) {
      const serializationConflict =
        e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034";
      if (serializationConflict && attempt < MAX_ATTEMPTS) continue;
      throw e;
    }
  }
  throw new HttpError(409, "Approval could not be decided due to concurrent activity; try again");
}
