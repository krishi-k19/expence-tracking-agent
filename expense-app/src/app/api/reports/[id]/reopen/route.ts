import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { reopenReport } from "@/core/services/reports";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    return NextResponse.json(await reopenReport(user, id));
  } catch (error) {
    return handleRouteError(error);
  }
}
