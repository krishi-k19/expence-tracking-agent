import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { setExpenseConfirmed } from "@/core/services/expenses";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (typeof body?.confirmed !== "boolean") {
      return NextResponse.json({ error: "confirmed must be true or false" }, { status: 422 });
    }
    const expense = await setExpenseConfirmed(user, id, body.confirmed);
    return NextResponse.json(expense);
  } catch (error) {
    return handleRouteError(error);
  }
}
