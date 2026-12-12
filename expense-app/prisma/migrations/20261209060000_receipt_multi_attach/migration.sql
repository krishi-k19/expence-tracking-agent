-- Receipts attach to expenses through a many-to-many link table: one
-- physical receipt (one photo) can cover several line items. Existing
-- single attachments are carried over.
CREATE TABLE "ReceiptExpenseLink" (
    "receiptId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,

    CONSTRAINT "ReceiptExpenseLink_pkey" PRIMARY KEY ("receiptId","expenseId")
);

-- Migrate existing single attachments into links.
INSERT INTO "ReceiptExpenseLink" ("receiptId", "expenseId")
SELECT "id", "expenseId" FROM "Receipt" WHERE "expenseId" IS NOT NULL;

-- AddForeignKey
ALTER TABLE "ReceiptExpenseLink" ADD CONSTRAINT "ReceiptExpenseLink_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Receipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceiptExpenseLink" ADD CONSTRAINT "ReceiptExpenseLink_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Drop the old single-attachment column (its compound FK goes with it).
ALTER TABLE "Receipt" DROP COLUMN "expenseId";
