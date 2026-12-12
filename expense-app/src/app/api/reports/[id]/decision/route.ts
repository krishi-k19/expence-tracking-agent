import { NextResponse } from "next/server";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { decideReport } from "@/core/services/reports";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const decision = body?.decision;
    if (decision !== "APPROVED" && decision !== "REJECTED") {
      return jsonError(422, "Decision must be APPROVED or REJECTED");
    }
    const note = body?.note;
    if (note !== undefined && note !== null && typeof note !== "string") {
      return jsonError(422, "Note must be a string or null");
    }
    return NextResponse.json(await decideReport(user, id, decision, note ?? null));
  } catch (error) {
    return handleRouteError(error);
  }
}
