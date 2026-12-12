import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { createExpense } from "@/core/services/expenses";
import { getReport } from "@/core/services/reports";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const report = await getReport(user, id);
    return NextResponse.json(report.expenses);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const expense = await createExpense(user, id, {
      date: body?.date,
      merchant: body?.merchant,
      category: body?.category,
      amount: body?.amount,
      description: body?.description,
    });
    return NextResponse.json(expense, { status: 201 });
  } catch (error) {
    return handleRouteError(error);
  }
}
