import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { BASE_URL, login, fetchT, authHeaders, confirmAllExpenses } from "./helpers";

// Input-validation gaps that only show at the API boundary: impossible
// calendar dates and wrongly-typed manager notes must be rejected with 422
// instead of corrupting data or crashing with a 500.
let alex: string;
let sam: string;
let reportId: string;
let expenseId: string;

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  sam = await login("sam@demo.dev");
  const res = await fetchT(`${BASE_URL}/api/reports`, {
    method: "POST",
    headers: { ...authHeaders(alex), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Validation gaps" }),
  });
  reportId = (await res.json()).id;
  const exp = await fetchT(`${BASE_URL}/api/reports/${reportId}/expenses`, {
    method: "POST",
    headers: { ...authHeaders(alex), "Content-Type": "application/json" },
    body: JSON.stringify({ date: "2026-12-01", merchant: "Lunch", category: "MEALS", amount: "20.00" }),
  });
  expenseId = (await exp.json()).id;
});

afterAll(async () => {
  // A rejected report must be reopened before it can be deleted.
  await fetchT(`${BASE_URL}/api/reports/${reportId}/reopen`, {
    method: "POST",
    headers: authHeaders(alex),
  });
  await fetchT(`${BASE_URL}/api/reports/${reportId}`, {
    method: "DELETE",
    headers: authHeaders(alex),
  });
});

async function createExpense(date: unknown): Promise<number> {
  const res = await fetchT(`${BASE_URL}/api/reports/${reportId}/expenses`, {
    method: "POST",
    headers: { ...authHeaders(alex), "Content-Type": "application/json" },
    body: JSON.stringify({ date, merchant: "M", category: "MEALS", amount: "10.00" }),
  });
  return res.status;
}

async function updateExpenseDate(date: unknown): Promise<number> {
  const res = await fetchT(`${BASE_URL}/api/expenses/${expenseId}`, {
    method: "PATCH",
    headers: { ...authHeaders(alex), "Content-Type": "application/json" },
    body: JSON.stringify({ date }),
  });
  return res.status;
}

async function decide(body: unknown): Promise<number> {
  const res = await fetchT(`${BASE_URL}/api/reports/${reportId}/decision`, {
    method: "POST",
    headers: { ...authHeaders(sam), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.status;
}

describe("input validation gaps", () => {
  it("rejects impossible dates on expense creation", async () => {
    expect(await createExpense("2026-02-30")).toBe(422); // Feb 30 does not exist
    expect(await createExpense("2026-11-31")).toBe(422); // rolls over to Dec 1
    expect(await createExpense("2026-13-01")).toBe(422); // month 13
    expect(await createExpense("2026-02-29")).toBe(422); // not a leap year
    expect(await createExpense("2026-12-01")).toBeLessThan(300); // real date ok
  });

  it("rejects impossible dates on expense update", async () => {
    expect(await updateExpenseDate("2026-02-30")).toBe(422);
    expect(await updateExpenseDate("2026-02-28")).toBeLessThan(300);
  });

  it("rejects wrongly-typed manager notes with 422, not a 500", async () => {
    // The report must be confirmed and submitted before a decision can run.
    await confirmAllExpenses(reportId, alex);
    await fetchT(`${BASE_URL}/api/reports/${reportId}/submit`, {
      method: "POST",
      headers: authHeaders(alex),
    });
    expect(await decide({ decision: "REJECTED", note: 42 })).toBe(422);
    expect(await decide({ decision: "REJECTED", note: { text: "no" } })).toBe(422);
    expect(await decide({ decision: "MAYBE" })).toBe(422);
    expect(await decide({ decision: "REJECTED", note: "Valid note" })).toBeLessThan(300);
  });
});
