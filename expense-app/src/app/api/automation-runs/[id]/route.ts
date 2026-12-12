import { NextResponse } from "next/server";
import { prisma } from "@/db";
import { requireUser, handleRouteError, jsonError } from "@/core/http";
import { assertCanRead, getReportOr404 } from "@/core/services/access";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const run = await prisma.automationRun.findUnique({ where: { id } });
    if (!run) return jsonError(404, "Automation run not found");
    const report = await getReportOr404(run.reportId);
    assertCanRead(user, report);
    return NextResponse.json(run);
  } catch (error) {
    return handleRouteError(error);
  }
}
