import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/db";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { evaluatePolicies, hasBlocking } from "@/core/domain/policy-engine";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (user.role !== "MANAGER") {
      return jsonError(403, "Only managers can view the review queue");
    }
    const reports = await prisma.expenseReport.findMany({
      where: { status: "SUBMITTED" },
      orderBy: { submittedAt: "asc" },
      include: {
        employee: { select: { name: true, email: true } },
        expenses: { include: { _count: { select: { receipts: true } } } },
      },
    });
    const rules = await prisma.policyRule.findMany({ where: { active: true } });
    const queue = reports.map((r) => {
      const violations = evaluatePolicies(
        r.expenses.map((e) => ({
          id: e.id,
          category: e.category,
          amount: new Prisma.Decimal(e.amount),
          date: e.date,
          receiptCount: e._count.receipts,
        })),
        rules,
      );
      const total = r.expenses.reduce(
        (acc, e) => acc.plus(new Prisma.Decimal(e.amount)),
        new Prisma.Decimal(0),
      );
      return {
        id: r.id,
        title: r.title,
        employee: r.employee,
        submittedAt: r.submittedAt,
        expenseCount: r.expenses.length,
        total: total.toFixed(2),
        warnings: violations.filter((v) => v.severity === "WARN").map((v) => v.message),
        hasBlocking: hasBlocking(violations),
      };
    });
    return NextResponse.json(queue);
  } catch (error) {
    return handleRouteError(error);
  }
}
