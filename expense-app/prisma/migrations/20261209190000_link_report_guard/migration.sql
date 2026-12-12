-- Pin the link to one shared report: a link row must reference a receipt
-- and an expense that BOTH belong to the same report. The two compound
-- foreign keys below make a cross-report link impossible at the DB level.
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_id_reportId_key" UNIQUE ("id", "reportId");

ALTER TABLE "ReceiptExpenseLink" ADD COLUMN "reportId" TEXT NOT NULL DEFAULT '__backfill__';

UPDATE "ReceiptExpenseLink"
SET "reportId" = (SELECT r."reportId" FROM "Receipt" r WHERE r."id" = "ReceiptExpenseLink"."receiptId");

-- Drop legacy links that are orphaned or span two reports: they predate the
-- DB-level guard and would make the new foreign keys below fail.
DELETE FROM "ReceiptExpenseLink" l
WHERE NOT EXISTS (SELECT 1 FROM "Receipt" r WHERE r."id" = l."receiptId")
   OR NOT EXISTS (SELECT 1 FROM "Expense" e WHERE e."id" = l."expenseId")
   OR (SELECT r."reportId" FROM "Receipt" r WHERE r."id" = l."receiptId")
      <> (SELECT e."reportId" FROM "Expense" e WHERE e."id" = l."expenseId");

ALTER TABLE "ReceiptExpenseLink" ALTER COLUMN "reportId" DROP DEFAULT;

ALTER TABLE "ReceiptExpenseLink" DROP CONSTRAINT "ReceiptExpenseLink_receiptId_fkey";
ALTER TABLE "ReceiptExpenseLink" DROP CONSTRAINT "ReceiptExpenseLink_expenseId_fkey";

ALTER TABLE "ReceiptExpenseLink" ADD CONSTRAINT "ReceiptExpenseLink_receiptId_reportId_fkey" FOREIGN KEY ("receiptId", "reportId") REFERENCES "Receipt"("id", "reportId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ReceiptExpenseLink" ADD CONSTRAINT "ReceiptExpenseLink_expenseId_reportId_fkey" FOREIGN KEY ("expenseId", "reportId") REFERENCES "Expense"("id", "reportId") ON DELETE CASCADE ON UPDATE CASCADE;
