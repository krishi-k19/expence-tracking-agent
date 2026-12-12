import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, authHeaders, fetchT, confirmAllExpenses } from "./helpers";
import { createApproval, decideApproval } from "@/core/services/approvals";
import type { SessionUser } from "@/core/http";

const prisma = new PrismaClient();

let alex: string;
let sam: string;
let pat: string;
let alexUser: SessionUser;

type ApiRes = { status: number; body: any };

async function api(method: string, path: string, cookie: string, json?: unknown): Promise<ApiRes> {
  const res = await fetchT(`${BASE_URL}${path}`, {
    method,
    headers: { ...authHeaders(cookie), ...(json ? { "Content-Type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  sam = await login("sam@demo.dev");
  pat = await login("pat@demo.dev");
  const u = await prisma.user.findUnique({ where: { email: "alex@demo.dev" } });
  alexUser = { id: u!.id, email: u!.email, name: u!.name, role: u!.role };
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function approvedReport(title: string): Promise<string> {
  const { body: r } = await api("POST", "/api/reports", alex, { title });
  await api("POST", `/api/reports/${r.id}/expenses`, alex, {
    date: "2026-12-01",
    merchant: "Lunch",
    category: "MEALS",
    amount: "20.00",
  });
  await confirmAllExpenses(r.id, alex);
  expect((await api("POST", `/api/reports/${r.id}/submit`, alex)).status).toBe(200);
  expect(
    (await api("POST", `/api/reports/${r.id}/decision`, sam, { decision: "APPROVED" })).status,
  ).toBe(200);
  return r.id;
}

async function runAutomation(title: string): Promise<{ runId: string; reportId: string }> {
  const reportId = await approvedReport(title);
  const approval = await createApproval(alexUser, reportId, "RUN_AUTOMATION", null);
  const decided = await decideApproval(alexUser, approval.id, "APPROVED");
  expect(decided.status).toBe("EXECUTED");

  const runRow = await prisma.automationRun.findFirstOrThrow({ where: { reportId } });
  const deadline = Date.now() + 90000;
  let run = await prisma.automationRun.findUniqueOrThrow({ where: { id: runRow.id } });
  while (run.status !== "SUCCESS" && run.status !== "FAILED" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    run = await prisma.automationRun.findUniqueOrThrow({ where: { id: runRow.id } });
  }
  expect(run.status).toBe("SUCCESS");
  expect(run.screenshotPath).toBeTruthy();
  expect(run.log).toContain("form filled");
  return { runId: runRow.id, reportId };
}

describe("automation", () => {
  it("4.1 portal serves the claim form", async () => {
    const res = await fetchT(`${process.env.PORTAL_URL ?? "http://portal:3001"}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Reimbursement Portal");
  });

  it("4.4 refuses automation requests on non-APPROVED reports", async () => {
    const { body: r } = await api("POST", "/api/reports", alex, { title: "Not approved yet" });
    await api("POST", `/api/reports/${r.id}/expenses`, alex, {
      date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00",
    });
    await expect(createApproval(alexUser, r.id, "RUN_AUTOMATION", null)).rejects.toThrow(/APPROVED/);
  });

  it("4.2 approved report -> approval -> worker fills the portal", async () => {
    const { runId, reportId } = await runAutomation("Portal submission");

    const portalUrl = process.env.PORTAL_URL ?? "http://portal:3001";
    const claims = await (await fetchT(`${portalUrl}/api/claims`)).json();
    expect(claims.some((c: any) => c.reportId === reportId && c.total === "20.00")).toBe(true);

    // the exact URL the report page's "(screenshot)" link generates (run id)
    const shot = await fetchT(`${BASE_URL}/api/screenshots/${runId}`, { headers: authHeaders(alex) });
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/png");
  });

  it("screenshot access: 401 anonymous, 403 other employee, 200 owner by run id", async () => {
    const { runId } = await runAutomation("Screenshot access");

    const anonymous = await fetchT(`${BASE_URL}/api/screenshots/${runId}`);
    expect(anonymous.status).toBe(401);

    const otherEmployee = await fetchT(`${BASE_URL}/api/screenshots/${runId}`, {
      headers: authHeaders(pat),
    });
    expect(otherEmployee.status).toBe(403);

    const owner = await fetchT(`${BASE_URL}/api/screenshots/${runId}`, {
      headers: authHeaders(alex),
    });
    expect(owner.status).toBe(200);
    expect(owner.headers.get("content-type")).toBe("image/png");
  });

  it("blocks claim endpoint without the token", async () => {
    const res = await fetchT(`${BASE_URL}/api/automation/claim`, { method: "POST" });
    expect(res.status).toBe(401);
  });
});
