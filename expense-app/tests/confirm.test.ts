import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, fetchT, confirmAllExpenses } from "./helpers";
import { createApproval, decideApproval } from "@/core/services/approvals";
import type { SessionUser } from "@/core/http";

// Per-expense employee confirmation: the checkbox next to each expense in the
// UI ("correct") is persisted and exposed to the agent; edits clear it.
const prisma = new PrismaClient();
let alexCookie: string;
let patCookie: string;
let alexUser: SessionUser;
let reportId: string;
let expenseId: string;

async function createDraft(title: string): Promise<string> {
  const res = await fetchT(`${BASE_URL}/api/reports`, {
    method: "POST",
    headers: { Cookie: alexCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  const report = await res.json();
  expect(res.ok).toBe(true);
  return report.id as string;
}

async function addExpense(reportId: string): Promise<string> {
  const res = await fetchT(`${BASE_URL}/api/reports/${reportId}/expenses`, {
    method: "POST",
    headers: { Cookie: alexCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ date: "2026-12-01", merchant: "Kebab Palace", category: "MEALS", amount: "12.50" }),
  });
  const expense = await res.json();
  expect(res.ok).toBe(true);
  return expense.id as string;
}

async function confirm(expenseId: string, confirmed: boolean, cookie = alexCookie) {
  return fetchT(`${BASE_URL}/api/expenses/${expenseId}/confirm`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ confirmed }),
  });
}

beforeAll(async () => {
  alexCookie = await login("alex@demo.dev");
  patCookie = await login("pat@demo.dev");
  const u = await prisma.user.findUniqueOrThrow({ where: { email: "alex@demo.dev" } });
  alexUser = { id: u.id, email: u.email, name: u.name, role: u.role };
  reportId = await createDraft("Confirmation");
  expenseId = await addExpense(reportId);
});

afterAll(async () => {
  await prisma.approvalRequest.deleteMany({ where: { reportId } });
  await prisma.expense.deleteMany({ where: { reportId } });
  await prisma.expenseReport.deleteMany({ where: { id: reportId } });
  await prisma.$disconnect();
});

describe("expense confirmation checkbox", () => {
  it("confirms an expense and persists the confirmation", async () => {
    const res = await confirm(expenseId, true);
    expect(res.ok).toBe(true);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(stored.confirmedAt).not.toBeNull();
  });

  it("unconfirming clears it again", async () => {
    await expect(confirm(expenseId, true)).resolves.toBeTruthy();
    const res = await confirm(expenseId, false);
    expect(res.ok).toBe(true);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(stored.confirmedAt).toBeNull();
  });

  it("editing the expense clears a previous confirmation", async () => {
    await expect(confirm(expenseId, true)).resolves.toBeTruthy();
    const res = await fetchT(`${BASE_URL}/api/expenses/${expenseId}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ amount: "13.00" }),
    });
    expect(res.ok).toBe(true);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(stored.confirmedAt).toBeNull();
    expect(stored.amount.toFixed(2)).toBe("13.00");
  });

  it("refuses a non-owner and a non-boolean body", async () => {
    const res = await confirm(expenseId, true, patCookie);
    expect(res.status).toBe(403);
    const bad = await confirm(expenseId, "yes" as unknown as boolean);
    expect(bad.status).toBe(422);
  });

  it("refuses a submitted report", async () => {
    await confirmAllExpenses(reportId, alexCookie);
    await fetchT(`${BASE_URL}/api/reports/${reportId}/submit`, {
      method: "POST",
      headers: { Cookie: alexCookie },
    });
    const res = await confirm(expenseId, true);
    expect(res.status).toBe(409);
    // Reopen for cleanup.
    await fetchT(`${BASE_URL}/api/reports/${reportId}/reopen`, {
      method: "POST",
      headers: { Cookie: alexCookie },
    });
  });

  it("refuses submission while an expense is unconfirmed", async () => {
    const draft = await createDraft("Unconfirmed submit");
    await addExpense(draft);
    const res = await fetchT(`${BASE_URL}/api/reports/${draft}/submit`, {
      method: "POST",
      headers: { Cookie: alexCookie },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("not confirmed");
  });

  it("unconfirming invalidates a pending submission approval", async () => {
    const draft = await createDraft("Unconfirm invalidates");
    const draftExpense = await addExpense(draft);
    await confirmAllExpenses(draft, alexCookie);
    const approval = await createApproval(alexUser, draft, "SUBMIT_CLAIM", null);
    expect(approval.status).toBe("PENDING");

    const res = await confirm(draftExpense, false);
    expect(res.ok).toBe(true);
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(after.status).toBe("INVALIDATED");
    await expect(decideApproval(alexUser, approval.id, "APPROVED")).rejects.toThrow(/not PENDING/);
  });

  it("the agent path is gated identically: request_submit_approval refuses unconfirmed expenses", async () => {
    const draft = await createDraft("Agent confirm gate");
    await addExpense(draft);
    await expect(createApproval(alexUser, draft, "SUBMIT_CLAIM", null)).rejects.toThrow(/not confirmed/);
    await confirmAllExpenses(draft, alexCookie);
    await expect(createApproval(alexUser, draft, "SUBMIT_CLAIM", null)).resolves.toBeTruthy();
  });
});
