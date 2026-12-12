import { prisma } from "@/db";
import type { ExpenseCategory } from "@prisma/client";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";
import { parseAmount } from "@/core/domain/money";
import { assertCanEdit, assertStillDraft, getReportOr404 } from "@/core/services/access";
import { serializeExpense } from "@/core/serialize";
import { invalidatePendingApprovals } from "@/core/services/invalidate-approvals";
import { withReportLock } from "@/core/services/report-lock";

const CATEGORIES: ExpenseCategory[] = ["MEALS", "TRAVEL", "LODGING", "TRANSPORT", "SUPPLIES", "OTHER"];

function parseDate(input: unknown): Date {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    throw new HttpError(422, "Date is required in YYYY-MM-DD format");
  }
  // Round-trip check: new Date() silently rolls impossible dates over
  // (2026-02-30 -> March, 2026-11-31 -> December), so the components must
  // match exactly for the date to be real.
  const [year, month, day] = input.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new HttpError(422, "Invalid calendar date");
  }
  return date;
}

function parseCategory(input: unknown): ExpenseCategory {
  if (typeof input !== "string" || !CATEGORIES.includes(input as ExpenseCategory)) {
    throw new HttpError(422, `Category must be one of: ${CATEGORIES.join(", ")}`);
  }
  return input as ExpenseCategory;
}

function parseMerchant(input: unknown): string {
  const s = typeof input === "string" ? input.trim() : "";
  if (!s || s.length > 200) throw new HttpError(422, "Merchant is required (1-200 characters)");
  return s;
}

function parseDescription(input: unknown): string | null {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "string" || input.trim().length > 1000) {
    throw new HttpError(422, "Description must be at most 1000 characters");
  }
  return input.trim();
}

export type ExpenseInput = {
  date: unknown;
  merchant: unknown;
  category: unknown;
  amount: unknown;
  description?: unknown;
};

export async function createExpense(actor: SessionUser, reportId: string, input: ExpenseInput) {
  const report = await getReportOr404(reportId);
  assertCanEdit(actor, report);
  const data = {
    date: parseDate(input.date),
    merchant: parseMerchant(input.merchant),
    category: parseCategory(input.category),
    amount: parseAmount(input.amount),
    description: parseDescription(input.description),
  };
  return withReportLock(reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: reportId } }));
    const expense = await tx.expense.create({ data: { reportId, ...data } });
    await invalidatePendingApprovals(reportId, tx);
    return serializeExpense(expense);
  });
}

async function getExpenseOr404(expenseId: string) {
  const expense = await prisma.expense.findUnique({ where: { id: expenseId } });
  if (!expense) throw new HttpError(404, "Expense not found");
  return expense;
}

export async function updateExpense(
  actor: SessionUser,
  expenseId: string,
  input: ExpenseInput,
  expectedReportId?: string,
) {
  const expense = await getExpenseOr404(expenseId);
  // Callers (the agent tools) can require the expense to belong to a specific
  // report: a cross-report id is treated as not existing there.
  if (expectedReportId && expense.reportId !== expectedReportId) {
    throw new HttpError(404, "Expense not found on this report");
  }
  const report = await getReportOr404(expense.reportId);
  assertCanEdit(actor, report);
  const data = {
    date: input.date !== undefined ? parseDate(input.date) : undefined,
    merchant: input.merchant !== undefined ? parseMerchant(input.merchant) : undefined,
    category: input.category !== undefined ? parseCategory(input.category) : undefined,
    amount: input.amount !== undefined ? parseAmount(input.amount) : undefined,
    description: input.description !== undefined ? parseDescription(input.description) : undefined,
  };
  return withReportLock(expense.reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: expense.reportId } }));
    // Any change to the details invalidates a previous confirmation: the
    // employee must re-check the box after every edit.
    const updated = await tx.expense.update({ where: { id: expenseId }, data: { ...data, confirmedAt: null } });
    await invalidatePendingApprovals(expense.reportId, tx);
    return serializeExpense(updated);
  });
}

export async function setExpenseConfirmed(actor: SessionUser, expenseId: string, confirmed: boolean) {
  const expense = await getExpenseOr404(expenseId);
  const report = await getReportOr404(expense.reportId);
  assertCanEdit(actor, report);
  return withReportLock(expense.reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: expense.reportId } }));
    const updated = await tx.expense.update({
      where: { id: expenseId },
      data: { confirmedAt: confirmed ? new Date() : null },
    });
    // A confirmation flip changes the report's content state (it is part of
    // the approval stateHash), so any pending submission approval dies —
    // unchecking a box must invalidate an approval that was requested while
    // the expense was still confirmed.
    if ((updated.confirmedAt !== null) !== (expense.confirmedAt !== null)) {
      await invalidatePendingApprovals(expense.reportId, tx);
    }
    return serializeExpense(updated);
  });
}

export async function deleteExpense(actor: SessionUser, expenseId: string) {
  const expense = await getExpenseOr404(expenseId);
  const report = await getReportOr404(expense.reportId);
  assertCanEdit(actor, report);
  return withReportLock(expense.reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: expense.reportId } }));
    // Cascading link deletion: the receipt rows survive, detached.
    await tx.receiptExpenseLink.deleteMany({ where: { expenseId } });
    await tx.expense.delete({ where: { id: expenseId } });
    await invalidatePendingApprovals(expense.reportId, tx);
    return { ok: true };
  });
}
