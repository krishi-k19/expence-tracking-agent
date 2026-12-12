import type { ReportStatus } from "@prisma/client";
import { HttpError } from "@/core/http";

const TRANSITIONS: Record<ReportStatus, ReportStatus[]> = {
  DRAFT: ["SUBMITTED"],
  SUBMITTED: ["APPROVED", "REJECTED"],
  APPROVED: [],
  REJECTED: ["DRAFT"],
};

export function canTransition(from: ReportStatus, to: ReportStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: ReportStatus, to: ReportStatus): void {
  if (!canTransition(from, to)) {
    throw new HttpError(409, `Cannot change report from ${from} to ${to}`);
  }
}

export type { ReportStatus };
