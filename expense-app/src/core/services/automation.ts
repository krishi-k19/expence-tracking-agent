import { randomUUID } from "crypto";
import { prisma } from "@/db";
import { Prisma } from "@prisma/client";

export const DEFAULT_LEASE_MS = 10 * 60 * 1000;

// A RUNNING run whose lease expired belongs to a dead worker (single-worker
// design): put it back in the queue so it can be retried. The expired
// attempt's identity is cleared so its worker can never record a result
// for the run again.
export async function requeueStaleRuns(leaseMs: number = DEFAULT_LEASE_MS): Promise<number> {
  const cutoff = new Date(Date.now() - leaseMs);
  const res = await prisma.automationRun.updateMany({
    where: { status: "RUNNING", updatedAt: { lt: cutoff } },
    data: { status: "QUEUED", attemptId: null },
  });
  return res.count;
}

// Atomically claim the oldest QUEUED run. Two concurrent claimers can never
// receive the same run: the conditional updateMany only succeeds for the
// claimer that flips it from QUEUED to RUNNING; losers retry with the next
// candidate. Since every iteration either returns or removes a run from the
// QUEUED pool, the loop terminates. Each claim mints a fresh attemptId that
// the worker must echo back when posting its result.
export async function claimNextRun(): Promise<{
  id: string;
  attemptId: string;
  report: {
    reportId: string;
    employeeName: string;
    title: string;
    total: string;
    itemCount: number;
  };
} | null> {
  await requeueStaleRuns();
  while (true) {
    const candidate = await prisma.automationRun.findFirst({
      where: { status: "QUEUED" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!candidate) return null;
    const attemptId = randomUUID();
    const claimed = await prisma.automationRun.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: { status: "RUNNING", attemptId },
    });
    if (claimed.count === 0) continue;
    return buildClaimPayload(candidate.id, attemptId);
  }
}

async function buildClaimPayload(runId: string, attemptId: string) {
  const run = await prisma.automationRun.findUniqueOrThrow({
    where: { id: runId },
    include: { report: { include: { employee: true } } },
  });
  const expenses = await prisma.expense.findMany({ where: { reportId: run.reportId } });
  const total = expenses.reduce(
    (acc, e) => acc.plus(new Prisma.Decimal(e.amount)),
    new Prisma.Decimal(0),
  );
  return {
    id: run.id,
    attemptId,
    report: {
      reportId: run.reportId,
      employeeName: run.report.employee.name,
      title: run.report.title,
      total: total.toFixed(2),
      itemCount: expenses.length,
    },
  };
}
