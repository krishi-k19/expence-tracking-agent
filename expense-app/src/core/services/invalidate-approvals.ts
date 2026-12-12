import { prisma } from "@/db";
import type { Prisma } from "@prisma/client";

export async function invalidatePendingApprovals(
  reportId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  await client.approvalRequest.updateMany({
    where: { reportId, status: "PENDING" },
    data: { status: "INVALIDATED" },
  });
}
