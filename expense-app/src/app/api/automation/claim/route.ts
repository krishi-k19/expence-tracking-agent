import { NextResponse } from "next/server";
import { jsonError, handleRouteError } from "@/core/http";
import { claimNextRun } from "@/core/services/automation";

function tokenOk(request: Request): boolean {
  const expected = process.env.AUTOMATION_TOKEN ?? "dev-automation-token";
  return request.headers.get("x-automation-token") === expected;
}

export async function POST(request: Request) {
  try {
    if (!tokenOk(request)) return jsonError(401, "Invalid automation token");
    const claimed = await claimNextRun();
    if (!claimed) return new NextResponse(null, { status: 204 });
    return NextResponse.json(claimed);
  } catch (error) {
    return handleRouteError(error);
  }
}
