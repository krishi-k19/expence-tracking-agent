-- The employee confirms each expense as correct via a checkbox in the UI;
-- confirmation is cleared whenever the expense data changes.
-- AlterTable
ALTER TABLE "Expense" ADD COLUMN "confirmedAt" TIMESTAMP(3);
