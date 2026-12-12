import type { ExpenseCategory, PolicyRule, PolicySeverity } from "@prisma/client";
import { Prisma } from "@prisma/client";

export type ExpenseForPolicy = {
  id: string;
  category: ExpenseCategory;
  amount: Prisma.Decimal;
  date: Date;
  receiptCount: number;
};

export type PolicyViolation = {
  ruleName: string;
  severity: PolicySeverity;
  expenseId: string | null;
  message: string;
};

function categoryMatches(rule: PolicyRule, category: ExpenseCategory): boolean {
  return rule.category === null || rule.category === category;
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function evaluatePolicies(
  expenses: ExpenseForPolicy[],
  rules: PolicyRule[],
): PolicyViolation[] {
  const violations: PolicyViolation[] = [];
  const activeRules = rules.filter((r) => r.active);

  for (const rule of activeRules) {
    if (rule.ruleType === "PER_EXPENSE_CAP") {
      for (const e of expenses) {
        if (!categoryMatches(rule, e.category)) continue;
        if (e.amount.gt(rule.limitAmount)) {
          violations.push({
            ruleName: rule.name,
            severity: rule.severity,
            expenseId: e.id,
            message: `${e.category} expense of ${e.amount.toFixed(2)} exceeds the per-expense cap of ${rule.limitAmount.toFixed(2)}`,
          });
        }
      }
    }

    if (rule.ruleType === "PER_DAY_CAP") {
      const byDay = new Map<string, Prisma.Decimal>();
      for (const e of expenses) {
        if (!categoryMatches(rule, e.category)) continue;
        const key = dayKey(e.date);
        const sum = byDay.get(key) ?? new Prisma.Decimal(0);
        byDay.set(key, sum.plus(e.amount));
      }
      for (const [key, total] of byDay) {
        if (total.gt(rule.limitAmount)) {
          violations.push({
            ruleName: rule.name,
            severity: rule.severity,
            expenseId: null,
            message: `${rule.category ?? "All"} total of ${total.toFixed(2)} on ${key} exceeds the per-day cap of ${rule.limitAmount.toFixed(2)}`,
          });
        }
      }
    }

    if (rule.ruleType === "RECEIPT_REQUIRED_ABOVE") {
      for (const e of expenses) {
        if (!categoryMatches(rule, e.category)) continue;
        if (e.amount.gt(rule.limitAmount) && e.receiptCount === 0) {
          violations.push({
            ruleName: rule.name,
            severity: rule.severity,
            expenseId: e.id,
            message: `Expense of ${e.amount.toFixed(2)} exceeds ${rule.limitAmount.toFixed(2)} and needs a receipt`,
          });
        }
      }
    }
  }

  return violations.sort((a, b) => a.ruleName.localeCompare(b.ruleName) || a.message.localeCompare(b.message));
}

export function hasBlocking(violations: PolicyViolation[]): boolean {
  return violations.some((v) => v.severity === "BLOCK");
}
