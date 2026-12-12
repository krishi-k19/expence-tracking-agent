import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, authHeaders, confirmAllExpenses } from "./helpers";
import { createApproval, decideApproval } from "@/core/services/approvals";
import type { SessionUser } from "@/core/http";

const prisma = new PrismaClient();

let alex: string;
let pat: string;
let alexUser: SessionUser;

type ApiRes = { status: number; body: any };

async function api(method: string, path: string, cookie: string, json?: unknown): Promise<ApiRes> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { ...authHeaders(cookie), ...(json ? { "Content-Type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function chat(reportId: string, message: string): Promise<ApiRes> {
  return api("POST", `/api/reports/${reportId}/chat`, alex, { message });
}

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  pat = await login("pat@demo.dev");
  const u = await prisma.user.findUnique({ where: { email: "alex@demo.dev" } });
  alexUser = { id: u!.id, email: u!.email, name: u!.name, role: u!.role };
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function newReport(title: string): Promise<string> {
  const { body } = await api("POST", "/api/reports", alex, { title });
  return body.id;
}

describe("agent chat and tools", () => {
  it("3.1 creates an expense via chat", async () => {
    const id = await newReport("Agent chat expense");
    const r = await chat(id, "Add an expense to this report: lunch at Kebab Palace on 2026-12-01, category MEALS, amount 23.40.");
    expect(r.status).toBe(200);
    expect(r.body.reply).toBeTruthy();
    const report = (await api("GET", `/api/reports/${id}`, alex)).body;
    const match = report.expenses.find((e: any) => e.amount === "23.40");
    expect(match?.merchant).toBe("Kebab Palace");
  });

  it("3.2 extracts an expense from receipt OCR via chat", async () => {
    const id = await newReport("Agent OCR expense");
    const png = await import("node:fs").then((fs) =>
      fs.readFileSync("scripts/probe-receipt.png"),
    );
    const form = new FormData();
    form.append("file", new File([png], "receipt.png", { type: "image/png" }));
    const up = await fetch(`${BASE_URL}/api/reports/${id}/receipts`, {
      method: "POST",
      headers: authHeaders(alex),
      body: form,
    });
    expect(up.status).toBe(201);
    const report = (await api("GET", `/api/reports/${id}`, alex)).body;
    const receipt = report.receipts[0];
    expect(receipt.ocrText).toBeTruthy();
    expect(receipt.ocrText).toContain("12.50");

    const r = await chat(
      id,
      `Receipt ${receipt.id} was uploaded. Read its OCR text and create the matching expense on this report.`,
    );
    expect(r.status).toBe(200);
    const after = (await api("GET", `/api/reports/${id}`, alex)).body;
    const created = after.expenses.find((e: any) => e.amount === "12.50");
    expect(created).toBeDefined();
    expect(created.merchant.toLowerCase()).toContain("cafe");
  });

  it("3.8 persists chat history as rows", async () => {
    const id = await newReport("Agent history");
    await chat(id, "Reply with the single word: HERE");
    const history = await api("GET", `/api/reports/${id}/chat`, alex);
    expect(history.status).toBe(200);
    const roles = history.body.messages.map((m: any) => m.role);
    expect(roles).toContain("USER");
    expect(roles).toContain("ASSISTANT");
  });

  it("3.9 blocks chat on another user's report", async () => {
    const id = await newReport("Not yours pat");
    const res = await fetch(`${BASE_URL}/api/reports/${id}/chat`, {
      method: "POST",
      headers: { ...authHeaders(pat), "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hello" }),
    });
    expect(res.status).toBe(403);
  });
});

describe("approval requests and submission", () => {
  it("3.4 agent requests submit approval and it becomes PENDING", async () => {
    const id = await newReport("Agent approval");
    const exp = await api("POST", `/api/reports/${id}/expenses`, alex, {
      date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00",
    });
    // The agent only requests approval once every expense carries the
    // employee's confirmation checkbox.
    const conf = await api("POST", `/api/expenses/${exp.body.id}/confirm`, alex, { confirmed: true });
    expect(conf.status).toBe(200);
    const r = await chat(id, "The report is complete. Please request submit approval now.");
    expect(r.status).toBe(200);
    const report = (await api("GET", `/api/reports/${id}`, alex)).body;
    const pending = report.approvals.filter((a: any) => a.status === "PENDING");
    expect(pending.length).toBe(1);
  });

  it("3.5 repeated approval requests do not duplicate", async () => {
    const id = await newReport("No dup approvals");
    const exp = await api("POST", `/api/reports/${id}/expenses`, alex, {
      date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00",
    });
    await confirmAllExpenses(id, alex);
    const a1 = await createApproval(alexUser, id, "SUBMIT_CLAIM", null);
    const a2 = await createApproval(alexUser, id, "SUBMIT_CLAIM", null);
    expect(a2.id).toBe(a1.id);
    const count = await prisma.approvalRequest.count({ where: { reportId: id, status: "PENDING" } });
    expect(count).toBe(1);
  });

  it("3.6 editing the report invalidates the pending request", async () => {
    const id = await newReport("Invalidation");
    const exp = await api("POST", `/api/reports/${id}/expenses`, alex, {
      date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00",
    });
    await confirmAllExpenses(id, alex);
    const approval = await createApproval(alexUser, id, "SUBMIT_CLAIM", null);
    const patch = await api("PATCH", `/api/expenses/${exp.body.id}`, alex, { amount: "25.00" });
    expect(patch.status).toBe(200);
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(after.status).toBe("INVALIDATED");
    await expect(decideApproval(alexUser, approval.id, "APPROVED")).rejects.toThrow(/not PENDING/);
  });

  it("3.7 approving submits exactly once", async () => {
    const id = await newReport("Approve submit once");
    await api("POST", `/api/reports/${id}/expenses`, alex, {
      date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00",
    });
    await confirmAllExpenses(id, alex);
    const approval = await createApproval(alexUser, id, "SUBMIT_CLAIM", null);
    const result = await decideApproval(alexUser, approval.id, "APPROVED");
    expect(result.status).toBe("EXECUTED");
    const report = await prisma.expenseReport.findUniqueOrThrow({ where: { id } });
    expect(report.status).toBe("SUBMITTED");
    await expect(decideApproval(alexUser, approval.id, "APPROVED")).rejects.toThrow(/not PENDING/);
    const resubmit = await api("POST", `/api/reports/${id}/submit`, alex);
    expect(resubmit.status).toBe(409);
    const submissions = await prisma.expenseReport.count({ where: { id, status: "SUBMITTED" } });
    expect(submissions).toBe(1);
  });
});
