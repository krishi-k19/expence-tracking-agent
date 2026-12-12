import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { listReports, createReport } from "@/core/services/reports";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const reports = await listReports(user);
    return NextResponse.json(reports);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json().catch(() => null);
    const report = await createReport(user, { title: body?.title });
    return NextResponse.json(report, { status: 201 });
  } catch (error) {
    return handleRouteError(error);
  }
}
