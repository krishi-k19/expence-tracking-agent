import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, fetchT, confirmAllExpenses } from "./helpers";

// Browser tests for the manual UI flows, run against the isolated stack
// (app-test + db-test): everything created here lives in the isolated
// Postgres and volumes, never in existing demo data.
const prisma = new PrismaClient();
let browser: Browser;
let alexCookie: string;

// Smallest valid 1x1 PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

beforeAll(async () => {
  // A no-op when the image already carries the browser; a fallback download
  // otherwise. Runs before the first launch, outside per-test timeouts.
  execSync("npx playwright install chromium", { stdio: "inherit" });
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  alexCookie = await login("alex@demo.dev");
});

afterAll(async () => {
  await browser?.close();
  await prisma.$disconnect();
});

async function uiLogin(page: Page, email: string) {
  await page.goto(`${BASE_URL}/login`);
  await page.fill('input[type="email"]', email);
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE_URL}/`);
}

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
    body: JSON.stringify({ date: "2026-12-01", merchant: "Original merchant", category: "MEALS", amount: "20.00" }),
  });
  const expense = await res.json();
  expect(res.ok).toBe(true);
  return expense.id as string;
}

async function uploadReceipt(reportId: string, fileName: string): Promise<void> {
  const form = new FormData();
  form.append("file", new File([PNG_1X1], fileName, { type: "image/png" }));
  const res = await fetchT(`${BASE_URL}/api/reports/${reportId}/receipts`, {
    method: "POST",
    headers: { Cookie: alexCookie },
    body: form,
  });
  expect(res.ok).toBe(true);
}

describe("manual UI flows", () => {
  it("a manager sees the employee's receipts with a working file link and thumbnail", async () => {
    const reportId = await createDraft("UI manager receipts");
    await addExpense(reportId);
    await uploadReceipt(reportId, "receipt.png");

    const page = await browser.newPage();
    await uiLogin(page, "sam@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.waitForSelector('[data-testid="receipts"]');

    const link = page.locator('[data-testid="receipt-file"]');
    await link.waitFor();
    expect((await link.textContent())?.trim()).toBe("receipt.png");
    // The thumbnail actually loaded through the authorized file endpoint.
    await page.waitForFunction(
      () => document.querySelector<HTMLImageElement>('[data-testid="receipt-thumb"]')?.naturalWidth === 1,
    );
    await page.close();
  });

  it("an employee can rename a draft report", async () => {
    const reportId = await createDraft("UI rename draft");

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.fill('[data-testid="rename-input"]', "Renamed by UI test");
    await page.click('[data-testid="rename-save"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="report-title"]')?.textContent === "Renamed by UI test",
    );
    await page.close();

    const stored = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(stored.title).toBe("Renamed by UI test");
  });

  it("an employee can edit an expense on a draft report", async () => {
    const reportId = await createDraft("UI edit expense");
    const expenseId = await addExpense(reportId);

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.click('[data-testid="expense-edit"]');
    // The inline form starts prefilled with the current values.
    expect(await page.inputValue('[data-testid="edit-merchant"]')).toBe("Original merchant");
    await page.fill('[data-testid="edit-merchant"]', "Edited merchant");
    await page.fill('[data-testid="edit-amount"]', "12.75");
    await page.click('[data-testid="edit-save"]');
    await page.waitForFunction(() =>
      document.body.textContent?.includes("Edited merchant"),
    );
    await page.close();

    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(stored.merchant).toBe("Edited merchant");
    expect(stored.amount.toFixed(2)).toBe("12.75");
  });

  it("a rejected expense form keeps the entered values and shows the error", async () => {
    const reportId = await createDraft("UI form preserved");

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.fill('[data-testid="expense-date"]', "2026-12-01");
    await page.fill('[data-testid="expense-merchant"]', "Kept merchant");
    await page.fill('[data-testid="expense-amount"]', "not-a-number");
    await page.click('[data-testid="expense-add"]');
    await page.waitForSelector('[data-testid="form-error"]');
    expect(await page.inputValue('[data-testid="expense-merchant"]')).toBe("Kept merchant");
    expect(await page.inputValue('[data-testid="expense-amount"]')).toBe("not-a-number");
    await page.close();
  });

  it("an employee can delete a draft report", async () => {
    const reportId = await createDraft("UI delete draft");

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.click('[data-testid="delete-report"]');
    await page.waitForURL(`${BASE_URL}/`);
    await page.close();

    expect(await prisma.expenseReport.findUnique({ where: { id: reportId } })).toBeNull();
  });

  it("a non-owner employee is shown the forbidden state", async () => {
    const reportId = await createDraft("UI forbidden");

    const page = await browser.newPage();
    await uiLogin(page, "pat@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.waitForSelector('[data-testid="forbidden"]');
    await page.close();
  });

  it("a missing report is shown the not-found state", async () => {
    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/does-not-exist`);
    await page.waitForSelector('[data-testid="not-found"]');
    await page.close();
  });

  it("a server error is distinguished from a missing report and recovers via retry", async () => {
    const reportId = await createDraft("UI server error");
    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.route(`${BASE_URL}/api/reports/${reportId}`, (route) => route.fulfill({ status: 500, body: "boom" }));
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.waitForSelector('[data-testid="load-error"]');
    // Recovery: stop faking the failure and retry.
    await page.unroute(`${BASE_URL}/api/reports/${reportId}`);
    await page.click('[data-testid="retry"]');
    await page.waitForSelector('[data-testid="report-title"]');
    await page.close();
  });

  it("a network failure while adding an expense preserves the input and recovers", async () => {
    const reportId = await createDraft("UI network failure");
    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.route(`${BASE_URL}/api/reports/${reportId}/expenses`, (route) => route.abort());
    await page.fill('[data-testid="expense-date"]', "2026-12-02");
    await page.fill('[data-testid="expense-merchant"]', "Offline merchant");
    await page.fill('[data-testid="expense-amount"]', "9.50");
    await page.click('[data-testid="expense-add"]');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="form-error"]')?.textContent?.includes("Network error"),
    );
    expect(await page.inputValue('[data-testid="expense-merchant"]')).toBe("Offline merchant");
    expect(await page.inputValue('[data-testid="expense-amount"]')).toBe("9.50");
    // Recovery: reconnect and resubmit the preserved form.
    await page.unroute(`${BASE_URL}/api/reports/${reportId}/expenses`);
    await page.click('[data-testid="expense-add"]');
    await page.waitForFunction(() => document.body.textContent?.includes("Offline merchant"));
    await page.close();
  });

  it("a failed chat message keeps the typed input", async () => {
    const reportId = await createDraft("UI chat failure");
    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    // Abort only the chat POST; the page's chat GET must still work.
    await page.route(`${BASE_URL}/api/reports/${reportId}/chat`, (route) => {
      if (route.request().method() === "POST") return route.abort();
      return route.fallback();
    });
    await page.fill('input[placeholder^="e.g. Add a"]', "Remember my message");
    await page.click('button:has-text("Send")');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="form-error"]')?.textContent?.includes("Network error"),
    );
    expect(await page.inputValue('input[placeholder^="e.g. Add a"]')).toBe("Remember my message");
    await page.close();
  });

  it("a stale manager decision reports the conflict and keeps the note", async () => {
    const reportId = await createDraft("UI stale decision");
    await addExpense(reportId);
    await confirmAllExpenses(reportId, alexCookie);
    await fetchT(`${BASE_URL}/api/reports/${reportId}/submit`, { method: "POST", headers: { Cookie: alexCookie } });

    const page = await browser.newPage();
    await uiLogin(page, "sam@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.waitForSelector('[data-testid="approve-report"]');
    // Another manager decides first; the open page is now stale.
    await fetchT(`${BASE_URL}/api/reports/${reportId}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: await login("sam@demo.dev") },
      body: JSON.stringify({ decision: "APPROVED" }),
    });
    await page.fill('[data-testid="manager-note"]', "Looks fine to me");
    await page.click('[data-testid="approve-report"]');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="form-error"]')?.textContent?.includes("a decision was already made"),
    );
    expect(await page.inputValue('[data-testid="manager-note"]')).toBe("Looks fine to me");
    await page.close();
  });

  it("the full review flow: employee submits, manager reviews and approves with a note", async () => {
    const reportId = await createDraft("UI full review flow");
    await addExpense(reportId);
    await uploadReceipt(reportId, "invoice.png");

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    // The submit button refuses until every expense is confirmed: check the
    // employee confirmation box first.
    const confirmBox = page.locator('[data-testid="confirm-expense"]').first();
    await confirmBox.waitFor();
    await confirmBox.check();
    await page.click('[data-testid="submit-report"]');
    await page.waitForFunction(() => document.body.textContent?.includes("(SUBMITTED)"));

    // The manager signs in and opens the report from the review queue.
    await page.goto(`${BASE_URL}/`);
    await page.click('button:has-text("Sign out")');
    await page.waitForURL(`${BASE_URL}/login`);
    await uiLogin(page, "sam@demo.dev");
    // Target by id: earlier aborted runs can leave same-titled reports behind.
    await page.click(`a[href="/reports/${reportId}"]`);
    await page.waitForSelector('[data-testid="receipts"] [data-testid="receipt-file"]');
    await page.fill('[data-testid="manager-note"]', "Receipt checks out, approved");
    await page.click('[data-testid="approve-report"]');
    await page.waitForFunction(() => document.body.textContent?.includes("Manager note: Receipt checks out, approved"));
    await page.close();

    // Back on the manager home: the report left "Pending review" and shows
    // under the "Decided" tab with its APPROVED badge.
    const mpage = await browser.newPage();
    await uiLogin(mpage, "sam@demo.dev");
    await mpage.waitForSelector('[role="tablist"]');
    await mpage.click('[role="tab"]:has-text("Decided")');
    await mpage.waitForSelector(`a[href="/reports/${reportId}"] .status-APPROVED`);
    await mpage.close();

    const stored = await prisma.expenseReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(stored.status).toBe("APPROVED");
    expect(stored.decisionNote).toBe("Receipt checks out, approved");
    expect(stored.decidedAt).not.toBeNull();
  });

  it("assistant chat messages render confirmation tables as real tables", async () => {
    const reportId = await createDraft("UI chat table");
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "alex@demo.dev" } });
    const thread = await prisma.agentThread.create({ data: { reportId, userId: u.id } });
    await prisma.agentMessage.create({
      data: {
        threadId: thread.id,
        role: "ASSISTANT",
        content: [
          "Here is what I recorded:",
          "",
          "| Date | Merchant | Category | Amount | Description |",
          "| --- | --- | --- | --- | --- |",
          "| 2026-12-01 | Kebab Palace | MEALS | 12.50 | Team lunch |",
          "| 2026-12-02 | City Cab | TRANSPORT | 8.00 |  |",
          "",
          "Please confirm or correct.",
        ].join("\n"),
      },
    });

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    await page.waitForSelector('[data-testid="chat"] table');
    const headers = await page.$$eval('[data-testid="chat"] thead th', (ths) => ths.map((t) => t.textContent));
    expect(headers).toEqual(["Date", "Merchant", "Category", "Amount", "Description"]);
    const rows = await page.$$eval('[data-testid="chat"] tbody tr', (trs) =>
      trs.map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => td.textContent)),
    );
    expect(rows).toEqual([
      ["2026-12-01", "Kebab Palace", "MEALS", "12.50", "Team lunch"],
      ["2026-12-02", "City Cab", "TRANSPORT", "8.00", ""],
    ]);
    // User messages stay plain text — no markdown interpretation.
    expect(await page.$$eval('[data-testid="chat"] table', (t) => t.length)).toBe(1);
    await page.close();

    await prisma.agentMessage.deleteMany({ where: { threadId: thread.id } });
    await prisma.agentThread.delete({ where: { id: thread.id } });
  });

  it("per-expense confirmation checkboxes persist across reloads", async () => {
    const reportId = await createDraft("UI confirm checkboxes");
    await addExpense(reportId);
    await addExpense(reportId);

    const page = await browser.newPage();
    await uiLogin(page, "alex@demo.dev");
    await page.goto(`${BASE_URL}/reports/${reportId}`);
    const boxes = page.locator('[data-testid="confirm-expense"]');
    await boxes.first().waitFor();
    expect(await boxes.count()).toBe(2);
    expect(await boxes.nth(0).isChecked()).toBe(false);

    await boxes.first().check();
    await page.waitForFunction(() => document.body.textContent?.includes("(DRAFT)"));
    await page.reload();
    await page.locator('[data-testid="confirm-expense"]').first().waitFor();
    const after = page.locator('[data-testid="confirm-expense"]');
    expect(await after.nth(0).isChecked()).toBe(true);
    expect(await after.nth(1).isChecked()).toBe(false);
    await page.close();
  });
});
