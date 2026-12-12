import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { deleteReceipt } from "@/core/services/receipts";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    return NextResponse.json(await deleteReceipt(user, id));
  } catch (error) {
    return handleRouteError(error);
  }
}
