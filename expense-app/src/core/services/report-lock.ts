import { prisma } from "@/db";
import type { Prisma } from "@prisma/client";

// Per-report execution lock: the decision transaction and every report
// content mutation take the same transaction-scoped advisory lock keyed on
// the report id. Edit-vs-decision becomes mutual exclusion — either the edit
// commits first (its invalidation flips the approval, the decision gets 409)
// or the decision commits first (the edit sees a non-DRAFT/non-mutable
// report and is refused). No interleaving can execute an approval against a
// report state other than the one that was validated.
//
// pg_advisory_xact_lock returns void, which Prisma cannot deserialize, so the
// lock call is wrapped in a CTE that selects a plain integer.

export function withReportLock<T>(
  reportId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockReport(tx, reportId);
    return fn(tx);
  });
}

export function lockReport(tx: Prisma.TransactionClient, reportId: string): Promise<unknown> {
  return tx.$queryRaw`
    WITH lock_cte AS (
      SELECT pg_advisory_xact_lock(hashtextextended(${reportId}::text, 0))
    )
    SELECT 1 AS locked FROM lock_cte
  `;
}
