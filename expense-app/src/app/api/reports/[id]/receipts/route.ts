import { NextResponse } from "next/server";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { saveReceipt } from "@/core/services/receipts";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !(file instanceof File)) {
      return jsonError(422, "A file field is required");
    }
    const receipt = await saveReceipt(user, id, file);
    return NextResponse.json(receipt, { status: 201 });
  } catch (error) {
    return handleRouteError(error);
  }
}
