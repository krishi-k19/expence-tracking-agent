import { NextResponse } from "next/server";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { attachReceipt } from "@/core/services/receipts";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (typeof body?.expenseId !== "string") {
      return jsonError(422, "expenseId is required");
    }
    return NextResponse.json(await attachReceipt(user, id, body.expenseId));
  } catch (error) {
    return handleRouteError(error);
  }
}
