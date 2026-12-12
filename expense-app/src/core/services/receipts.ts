import { randomUUID } from "crypto";
import { mkdir, unlink, writeFile, readFile } from "fs/promises";
import path from "path";
import { prisma } from "@/db";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";
import { assertCanEdit, assertCanRead, assertStillDraft, getReportOr404 } from "@/core/services/access";
import { invalidatePendingApprovals } from "@/core/services/invalidate-approvals";
import { ocrImage } from "@/core/services/ocr";
import { withReportLock } from "@/core/services/report-lock";

const MAX_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/pdf",
]);

export function receiptsDir(): string {
  return process.env.RECEIPTS_DIR ?? "/app/data/receipts";
}

function sanitizeExtension(fileName: string): string {
  const base = path.basename(fileName).replace(/[^A-Za-z0-9._-]/g, "");
  const ext = path.extname(base).toLowerCase();
  return /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : "";
}

async function writeReceiptFile(storedPath: string, data: Buffer): Promise<void> {
  const dir = receiptsDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, storedPath), data);
}

export async function saveReceipt(
  actor: SessionUser,
  reportId: string,
  file: File,
) {
  const report = await getReportOr404(reportId);
  assertCanEdit(actor, report);
  if (!ALLOWED_MIME.has(file.type)) {
    throw new HttpError(422, `Unsupported file type ${file.type || "(none)"}; use JPEG, PNG, WebP, HEIC or PDF`);
  }
  if (file.size > MAX_SIZE_BYTES) {
    throw new HttpError(422, "File is too large; the limit is 10MB");
  }
  // Slow work (file write + OCR) happens outside the report lock; only the
  // row insert and invalidation are serialized against decisions.
  const buffer = Buffer.from(await file.arrayBuffer());
  const storedPath = `${randomUUID()}${sanitizeExtension(file.name)}`;
  await writeReceiptFile(storedPath, buffer);
  const ocrText = await ocrImage(path.join(receiptsDir(), storedPath), file.type);
  try {
    return await withReportLock(reportId, async (tx) => {
      assertStillDraft(await tx.expenseReport.findUnique({ where: { id: reportId } }));
      const receipt = await tx.receipt.create({
        data: {
          reportId,
          storedPath,
          fileName: path.basename(file.name) || storedPath,
          mimeType: file.type,
          sizeBytes: buffer.length,
          ocrText,
        },
      });
      await invalidatePendingApprovals(reportId, tx);
      return receipt;
    });
  } catch (e) {
    // The report moved on while we worked: don't leave an orphan file.
    await removeReceiptFile(storedPath);
    throw e;
  }
}

export async function attachReceipt(
  actor: SessionUser,
  receiptId: string,
  expenseId: string,
  expectedReportId?: string,
) {
  const receipt = await prisma.receipt.findUnique({ where: { id: receiptId } });
  if (!receipt) throw new HttpError(404, "Receipt not found");
  // Callers (the agent tools) can require the receipt to belong to a specific
  // report: a cross-report id is treated as not existing there.
  if (expectedReportId && receipt.reportId !== expectedReportId) {
    throw new HttpError(404, "Receipt not found on this report");
  }
  const report = await getReportOr404(receipt.reportId);
  assertCanEdit(actor, report);
  const expense = await prisma.expense.findUnique({ where: { id: expenseId } });
  if (!expense) throw new HttpError(404, "Expense not found");
  if (expense.reportId !== receipt.reportId) {
    throw new HttpError(409, "Receipt and expense must belong to the same report");
  }
  return withReportLock(receipt.reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: receipt.reportId } }));
    // Idempotent: attaching the same receipt to the same expense twice is a
    // no-op, and one receipt may back several expenses.
    await tx.receiptExpenseLink.upsert({
      where: { receiptId_expenseId: { receiptId, expenseId } },
      create: { receiptId, expenseId, reportId: receipt.reportId },
      update: {},
    });
    await invalidatePendingApprovals(receipt.reportId, tx);
    return tx.receipt.findUniqueOrThrow({
      where: { id: receiptId },
      include: { expenseLinks: { include: { expense: { select: { id: true, merchant: true, amount: true } } } } },
    });
  });
}

export async function removeReceiptFile(storedPath: string): Promise<void> {
  try {
    await unlink(path.join(receiptsDir(), path.basename(storedPath)));
  } catch {
    // already gone; row deletion is authoritative
  }
}

export async function deleteReceipt(actor: SessionUser, receiptId: string) {
  const receipt = await prisma.receipt.findUnique({ where: { id: receiptId } });
  if (!receipt) throw new HttpError(404, "Receipt not found");
  const report = await getReportOr404(receipt.reportId);
  assertCanEdit(actor, report);
  await withReportLock(receipt.reportId, async (tx) => {
    assertStillDraft(await tx.expenseReport.findUnique({ where: { id: receipt.reportId } }));
    await tx.receipt.delete({ where: { id: receiptId } });
    await invalidatePendingApprovals(receipt.reportId, tx);
  });
  // File removal happens after commit; a missed unlink leaves a harmless
  // orphan that the row's absence makes invisible.
  await removeReceiptFile(receipt.storedPath);
  return { ok: true };
}

export async function getReceiptFile(actor: SessionUser, receiptId: string) {
  const receipt = await prisma.receipt.findUnique({ where: { id: receiptId } });
  if (!receipt) throw new HttpError(404, "Receipt not found");
  const report = await getReportOr404(receipt.reportId);
  assertCanRead(actor, report);
  try {
    const data = await readFile(path.join(receiptsDir(), path.basename(receipt.storedPath)));
    return { data, mimeType: receipt.mimeType, fileName: receipt.fileName, sizeBytes: receipt.sizeBytes };
  } catch {
    throw new HttpError(404, "Receipt file is missing from storage");
  }
}
