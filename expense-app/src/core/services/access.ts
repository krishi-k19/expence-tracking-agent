import { prisma } from "@/db";
import type { ExpenseReport } from "@prisma/client";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";

export type ReportRecord = ExpenseReport & { employeeId: string };

export async function getReportOr404(id: string): Promise<ReportRecord> {
  const report = await prisma.expenseReport.findUnique({ where: { id } });
  if (!report) throw new HttpError(404, "Report not found");
  return report;
}

export function assertCanRead(actor: SessionUser, report: ReportRecord): void {
  if (actor.role !== "MANAGER" && report.employeeId !== actor.id) {
    throw new HttpError(403, "You do not have access to this report");
  }
}

export function assertCanEdit(actor: SessionUser, report: ReportRecord): void {
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can do that");
  }
  if (report.status !== "DRAFT") {
    throw new HttpError(409, `Report is ${report.status}; only DRAFT reports can be changed`);
  }
}

// Re-check inside a report-locked transaction: the outer assertCanEdit ran
// before the lock was acquired, and a concurrent decision may have moved the
// report on since.
export function assertStillDraft(report: { status: string } | null): void {
  if (!report) throw new HttpError(404, "Report not found");
  if (report.status !== "DRAFT") {
    throw new HttpError(409, `Report is ${report.status}; only DRAFT reports can be changed`);
  }
}
