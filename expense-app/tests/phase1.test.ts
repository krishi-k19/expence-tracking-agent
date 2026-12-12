import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, authHeaders, confirmAllExpenses } from "./helpers";

const prisma = new PrismaClient();

let alex: string;
let pat: string;
let sam: string;

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

type ApiRes = { status: number; body: any };

async function api(
  method: string,
  path: string,
  cookie: string,
  opts: { json?: unknown; form?: FormData } = {},
): Promise<ApiRes> {
  const headers: Record<string, string> = authHeaders(cookie);
  let body: BodyInit | undefined;
  if (opts.form) {
    body = opts.form;
  } else if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers, body });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function newReport(cookie: string, title: string): Promise<string> {
  const { body } = await api("POST", "/api/reports", cookie, { json: { title } });
  return body.id;
}

async function addExpense(
  cookie: string,
  reportId: string,
  data: { date: string; merchant: string; category: string; amount: string },
): Promise<string> {
  const { body } = await api("POST", `/api/reports/${reportId}/expenses`, cookie, { json: data });
  return body.id;
}

async function uploadReceipt(cookie: string, reportId: string): Promise<string> {
  const form = new FormData();
  form.append("file", new File([png], "receipt.png", { type: "image/png" }));
  const { body } = await api("POST", `/api/reports/${reportId}/receipts`, cookie, { form });
  return body.id;
}

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  pat = await login("pat@demo.dev");
  sam = await login("sam@demo.dev");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("reports CRUD and ownership", () => {
  it("1.1 creates a report as DRAFT", async () => {
    const { status, body } = await api("POST", "/api/reports", alex, { json: { title: "Phase 1 trip" } });
    expect(status).toBe(201);
    expect(body.status).toBe("DRAFT");
  });

  it("1.2 lists only own reports for employees", async () => {
    await api("POST", "/api/reports", alex, { json: { title: "Alex only report" } });
    const { body: patList } = await api("GET", "/api/reports", pat);
    expect(patList.every((r: any) => r.title !== "Alex only report")).toBe(true);
    const { body: alexList } = await api("GET", "/api/reports", alex);
    expect(alexList.some((r: any) => r.title === "Alex only report")).toBe(true);
  });

  it("1.3 rejects reading another user's report", async () => {
    const id = await newReport(alex, "Alex private");
    const { status } = await api("GET", `/api/reports/${id}`, pat);
    expect(status).toBe(403);
  });

  it("1.4 patches own draft title", async () => {
    const id = await newReport(alex, "Old title");
    const { status, body } = await api("PATCH", `/api/reports/${id}`, alex, { json: { title: "New title" } });
    expect(status).toBe(200);
    expect(body.title).toBe("New title");
  });

  it("1.5 deletes an own draft report", async () => {
    const id = await newReport(alex, "To delete");
    const del = await api("DELETE", `/api/reports/${id}`, alex);
    expect(del.status).toBe(200);
    const get = await api("GET", `/api/reports/${id}`, alex);
    expect(get.status).toBe(404);
  });

  it("1.6 blocks mutations once submitted", async () => {
    const id = await newReport(alex, "Submitted lock");
    await addExpense(alex, id, { date: "2026-12-01", merchant: "Cafe", category: "MEALS", amount: "10.00" });
    await confirmAllExpenses(id, alex);
    const sub = await api("POST", `/api/reports/${id}/submit`, alex);
    expect(sub.status).toBe(200);
    const patch = await api("PATCH", `/api/reports/${id}`, alex, { json: { title: "X" } });
    expect(patch.status).toBe(409);
    const addExp = await api("POST", `/api/reports/${id}/expenses`, alex, {
      json: { date: "2026-12-01", merchant: "Cafe2", category: "MEALS", amount: "5.00" },
    });
    expect(addExp.status).toBe(409);
  });
});

describe("expenses validation and ownership", () => {
  it("1.7 stores an exact decimal amount", async () => {
    const id = await newReport(alex, "Decimal check");
    const exp = await addExpense(alex, id, { date: "2026-12-01", merchant: "Store", category: "SUPPLIES", amount: "75.50" });
    const { body } = await api("GET", `/api/reports/${id}`, alex);
    const stored = body.expenses.find((e: any) => e.id === exp);
    expect(stored.amount).toBe("75.50");
  });

  it("1.8 rejects invalid amounts", async () => {
    const id = await newReport(alex, "Bad amounts");
    for (const amount of ["abc", "-5.00", "0", "1.234", ""]) {
      const { status } = await api("POST", `/api/reports/${id}/expenses`, alex, {
        json: { date: "2026-12-01", merchant: "M", category: "MEALS", amount },
      });
      expect(status).toBe(422);
    }
  });

  it("1.9 rejects invalid categories and dates", async () => {
    const id = await newReport(alex, "Bad category");
    const badCat = await api("POST", `/api/reports/${id}/expenses`, alex, {
      json: { date: "2026-12-01", merchant: "M", category: "BOOZE", amount: "5.00" },
    });
    expect(badCat.status).toBe(422);
    const badDate = await api("POST", `/api/reports/${id}/expenses`, alex, {
      json: { date: "12/01/2026", merchant: "M", category: "MEALS", amount: "5.00" },
    });
    expect(badDate.status).toBe(422);
  });

  it("1.10 updates then deletes an expense", async () => {
    const id = await newReport(alex, "Update delete exp");
    const exp = await addExpense(alex, id, { date: "2026-12-01", merchant: "M", category: "MEALS", amount: "5.00" });
    const upd = await api("PATCH", `/api/expenses/${exp}`, alex, {
      json: { amount: "6.25", merchant: "M2" },
    });
    expect(upd.status).toBe(200);
    expect(upd.body.amount).toBe("6.25");
    const del = await api("DELETE", `/api/expenses/${exp}`, alex);
    expect(del.status).toBe(200);
  });

  it("1.11 blocks expense ops on another user's report", async () => {
    const id = await newReport(alex, "Alex report for pat attack");
    const { status } = await api("POST", `/api/reports/${id}/expenses`, pat, {
      json: { date: "2026-12-01", merchant: "M", category: "MEALS", amount: "5.00" },
    });
    expect(status).toBe(403);
  });
});

describe("receipts", () => {
  it("1.12 uploads and serves a receipt byte-identically", async () => {
    const id = await newReport(alex, "Receipt upload");
    const form = new FormData();
    form.append("file", new File([png], "receipt.png", { type: "image/png" }));
    const up = await api("POST", `/api/reports/${id}/receipts`, alex, { form });
    expect(up.status).toBe(201);
    expect(up.body.sizeBytes).toBe(png.length);
    const file = await fetch(`${BASE_URL}/api/receipts/${up.body.id}/file`, { headers: authHeaders(alex) });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.equals(png)).toBe(true);
  });

  it("1.13 enforces same-report attach at API and DB level", async () => {
    const r1 = await newReport(alex, "Attach A");
    const r2 = await newReport(alex, "Attach B");
    const exp = await addExpense(alex, r1, { date: "2026-12-01", merchant: "M", category: "MEALS", amount: "5.00" });
    const exp2 = await addExpense(alex, r2, { date: "2026-12-01", merchant: "M", category: "MEALS", amount: "5.00" });
    const rec = await uploadReceipt(alex, r1);

    const ok = await api("POST", `/api/receipts/${rec}/attach`, alex, { json: { expenseId: exp } });
    expect(ok.status).toBe(200);

    const rec2 = await uploadReceipt(alex, r1);
    const cross = await api("POST", `/api/receipts/${rec2}/attach`, alex, { json: { expenseId: exp2 } });
    expect(cross.status).toBe(409);

    await expect(
      prisma.receiptExpenseLink.create({ data: { receiptId: rec2, expenseId: exp2, reportId: r1 } }),
    ).rejects.toThrow();
  });

  it("1.22 lets one receipt back several expenses and counts for each", async () => {
    const r = await newReport(alex, "Shared receipt");
    const e1 = await addExpense(alex, r, { date: "2026-12-01", merchant: "Gear", category: "SUPPLIES", amount: "30.00" });
    const e2 = await addExpense(alex, r, { date: "2026-12-02", merchant: "Gear 2", category: "SUPPLIES", amount: "30.00" });
    const rec = await uploadReceipt(alex, r);
    await api("POST", `/api/receipts/${rec}/attach`, alex, { json: { expenseId: e1 } });
    const second = await api("POST", `/api/receipts/${rec}/attach`, alex, { json: { expenseId: e2 } });
    expect(second.status).toBe(200);
    // Both expenses now count the same receipt; the policy gate passes.
    const { body } = await api("GET", `/api/reports/${r}`, alex);
    expect(body.expenses.every((e: any) => e._count.receipts === 1)).toBe(true);
    await confirmAllExpenses(r, alex);
    const sub = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub.status).toBe(200);
  });

  it("1.14 deletes own receipt and its file", async () => {
    const r = await newReport(alex, "Receipt delete");
    const rec = await uploadReceipt(alex, r);
    const del = await api("DELETE", `/api/receipts/${rec}`, alex);
    expect(del.status).toBe(200);
    const file = await fetch(`${BASE_URL}/api/receipts/${rec}/file`, { headers: authHeaders(alex) });
    expect(file.status).toBe(404);
  });

  it("1.15 blocks deleting another user's receipt", async () => {
    const r = await newReport(alex, "Pat no touch");
    const rec = await uploadReceipt(alex, r);
    const { status } = await api("DELETE", `/api/receipts/${rec}`, pat);
    expect(status).toBe(403);
  });
});

describe("policy engine and submission", () => {
  it("1.16 surfaces WARN violations without blocking submission", async () => {
    const r = await newReport(alex, "Warn meals");
    const exp = await addExpense(alex, r, { date: "2026-12-01", merchant: "Fancy", category: "MEALS", amount: "80.00" });
    const rec = await uploadReceipt(alex, r);
    await api("POST", `/api/receipts/${rec}/attach`, alex, { json: { expenseId: exp } });
    const { body } = await api("GET", `/api/reports/${r}`, alex);
    const warn = body.policyViolations.find((v: any) => v.severity === "WARN");
    expect(warn?.ruleName).toBe("Meals per-expense cap");
    expect(body.hasBlockingViolations).toBe(false);
    await confirmAllExpenses(r, alex);
    const sub = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub.status).toBe(200);
  });

  it("1.17 blocks on per-day cap aggregates", async () => {
    const r = await newReport(alex, "Lodging day cap");
    await addExpense(alex, r, { date: "2026-12-01", merchant: "Hotel A", category: "LODGING", amount: "200.00" });
    await addExpense(alex, r, { date: "2026-12-01", merchant: "Hotel B", category: "LODGING", amount: "150.00" });
    const sub = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub.status).toBe(422);
    expect(sub.body.error).toContain("per-day cap");
  });

  it("1.18 blocks over-25 expenses without a receipt, passes with one", async () => {
    const r = await newReport(alex, "Receipt required");
    const exp = await addExpense(alex, r, { date: "2026-12-01", merchant: "Gear", category: "SUPPLIES", amount: "30.00" });
    const sub1 = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub1.status).toBe(422);
    expect(sub1.body.error).toContain("needs a receipt");
    const rec = await uploadReceipt(alex, r);
    const att = await api("POST", `/api/receipts/${rec}/attach`, alex, { json: { expenseId: exp } });
    expect(att.status).toBe(200);
    await confirmAllExpenses(r, alex);
    const sub2 = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub2.status).toBe(200);
  });

  it("1.19 refuses to submit an empty report", async () => {
    const r = await newReport(alex, "Empty report");
    const { status, body } = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(status).toBe(422);
    expect(body.error).toContain("empty report");
  });

  it("1.21 submits a valid report exactly once", async () => {
    const r = await newReport(alex, "Valid submit");
    await addExpense(alex, r, { date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00" });
    await confirmAllExpenses(r, alex);
    const sub = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(sub.status).toBe(200);
    expect(sub.body.status).toBe("SUBMITTED");
    expect(sub.body.submittedAt).not.toBeNull();
    const again = await api("POST", `/api/reports/${r}/submit`, alex);
    expect(again.status).toBe(409);
  });

  it("1.22 reopens a rejected report for the owner only", async () => {
    const r = await newReport(alex, "Reject and reopen");
    await addExpense(alex, r, { date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00" });
    await confirmAllExpenses(r, alex);
    await api("POST", `/api/reports/${r}/submit`, alex);
    const rej = await api("POST", `/api/reports/${r}/decision`, sam, {
      json: { decision: "REJECTED", note: "Fix the merchant" },
    });
    expect(rej.status).toBe(200);
    const patReopen = await api("POST", `/api/reports/${r}/reopen`, pat);
    expect(patReopen.status).toBe(403);
    const reopen = await api("POST", `/api/reports/${r}/reopen`, alex);
    expect(reopen.status).toBe(200);
    expect(reopen.body.status).toBe("DRAFT");
    expect(reopen.body.decisionNote).toBeNull();
    expect(reopen.body.decidedById).toBeNull();
  });
});
