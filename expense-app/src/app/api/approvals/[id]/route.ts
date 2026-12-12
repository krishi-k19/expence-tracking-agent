import { NextResponse } from "next/server";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { decideApproval } from "@/core/services/approvals";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (body?.decision !== "APPROVED" && body?.decision !== "REJECTED") {
      return jsonError(422, "Decision must be APPROVED or REJECTED");
    }
    return NextResponse.json(await decideApproval(user, id, body.decision));
  } catch (error) {
    return handleRouteError(error);
  }
}
