import type { Expense } from "@prisma/client";

export type SerializedExpense<T extends Expense> = Omit<T, "amount"> & { amount: string };

export function serializeExpense<T extends Expense>(expense: T): SerializedExpense<T> {
  return { ...expense, amount: expense.amount.toFixed(2) };
}
