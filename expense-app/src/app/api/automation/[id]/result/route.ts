import { NextResponse } from "next/server";
import { prisma } from "@/db";
import { handleRouteError, jsonError, HttpError } from "@/core/http";

type Ctx = { params: Promise<{ id: string }> };

function tokenOk(request: Request): boolean {
  const expected = process.env.AUTOMATION_TOKEN ?? "dev-automation-token";
  return request.headers.get("x-automation-token") === expected;
}

export async function POST(request: Request, { params }: Ctx) {
  try {
    if (!tokenOk(request)) return jsonError(401, "Invalid automation token");
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (body?.status !== "SUCCESS" && body?.status !== "FAILED") {
      return jsonError(422, "status must be SUCCESS or FAILED");
    }
    if (typeof body.attemptId !== "string" || body.attemptId.length === 0) {
      return jsonError(422, "attemptId is required (echo the value from the claim)");
    }
    const run = await prisma.automationRun.findUnique({ where: { id } });
    if (!run) throw new HttpError(404, "Automation run not found");

    // Atomic first-write-wins: only the current RUNNING attempt can record a
    // result; duplicate, late, or superseded attempts all fail the condition.
    const recorded = await prisma.automationRun.updateMany({
      where: { id, status: "RUNNING", attemptId: body.attemptId },
      data: {
        status: body.status,
        log: body.log ?? null,
        screenshotPath: body.screenshotPath ?? null,
      },
    });
    if (recorded.count === 1) {
      return NextResponse.json(await prisma.automationRun.findUniqueOrThrow({ where: { id } }));
    }

    // The conditional update lost: explain precisely why.
    const fresh = await prisma.automationRun.findUniqueOrThrow({ where: { id } });
    if (fresh.status === "SUCCESS" || fresh.status === "FAILED") {
      throw new HttpError(
        409,
        `Run is ${fresh.status}; result already recorded — the portal claim is deduplicated by report, no retry needed`,
      );
    }
    if (fresh.status === "QUEUED") {
      throw new HttpError(
        409,
        `Result rejected: attempt expired — the run was requeued after its worker stopped reporting`,
      );
    }
    if (fresh.attemptId !== body.attemptId) {
      throw new HttpError(
        409,
        `Result rejected: stale attempt — the run was re-claimed by another worker attempt`,
      );
    }
    throw new HttpError(409, `Run is ${fresh.status}; cannot record a result`);
  } catch (error) {
    return handleRouteError(error);
  }
}
