import { NextResponse } from "next/server";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { getHistory, runTurn } from "@/core/services/chat";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    return NextResponse.json(await getHistory(user, id));
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (typeof body?.message !== "string") {
      return jsonError(422, "message is required");
    }
    return NextResponse.json(await runTurn(user, id, body.message));
  } catch (error) {
    return handleRouteError(error);
  }
}
