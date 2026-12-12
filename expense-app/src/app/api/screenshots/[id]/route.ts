import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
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
    if (!run.screenshotPath) return jsonError(404, "No screenshot for this run");
    try {
      const data = await readFile(
        path.join(process.env.SCREENSHOTS_DIR ?? "/app/data/screenshots", path.basename(run.screenshotPath)),
      );
      return new NextResponse(new Uint8Array(data), { headers: { "Content-Type": "image/png" } });
    } catch {
      return jsonError(404, "Screenshot file is missing from storage");
    }
  } catch (error) {
    return handleRouteError(error);
  }
}
