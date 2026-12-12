import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { updateExpense, deleteExpense } from "@/core/services/expenses";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const expense = await updateExpense(user, id, {
      date: body?.date,
      merchant: body?.merchant,
      category: body?.category,
      amount: body?.amount,
      description: body?.description,
    });
    return NextResponse.json(expense);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    return NextResponse.json(await deleteExpense(user, id));
  } catch (error) {
    return handleRouteError(error);
  }
}
