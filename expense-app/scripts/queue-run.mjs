import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const report = await prisma.expenseReport.findFirstOrThrow({ where: { status: "APPROVED" } });
const run = await prisma.automationRun.create({
  data: { reportId: report.id, status: "QUEUED" },
});
console.log(`QUEUED ${run.id}`);
await prisma.$disconnect();
