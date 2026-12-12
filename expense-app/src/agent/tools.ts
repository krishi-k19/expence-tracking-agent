import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { SessionUser } from "@/core/http";
import { getReport } from "@/core/services/reports";
import { createExpense, updateExpense } from "@/core/services/expenses";
import { attachReceipt as attachReceiptService } from "@/core/services/receipts";
import { createApproval } from "@/core/services/approvals";

function wrap(name: string, fn: () => Promise<unknown>) {
  return fn()
    .then((v) => JSON.stringify({ ok: true, result: v }))
    .catch((e: any) =>
      JSON.stringify({ ok: false, error: e?.message ?? `${name} failed` }),
    );
}

export function buildTools(actor: SessionUser, reportId: string, threadId: string | null) {
  const getReportState = tool(
    async () =>
      wrap("get_report_state", async () => {
        const r = await getReport(actor, reportId);
        return {
          report: { id: r.id, title: r.title, status: r.status },
          expenses: r.expenses.map((e) => ({
            id: e.id,
            date: e.date,
            merchant: e.merchant,
            category: e.category,
            amount: e.amount,
            description: e.description,
            receiptCount: e._count.receipts,
            confirmed: !!e.confirmedAt,
          })),
          receipts: r.receipts.map((r) => ({
            id: r.id,
            fileName: r.fileName,
            expenseIds: r.expenseLinks.map((l) => l.expenseId),
            hasOcrText: !!r.ocrText,
          })),
          policyViolations: r.policyViolations,
          hasBlockingViolations: r.hasBlockingViolations,
        };
      }),
    {
      name: "get_report_state",
      description:
        "Get the full state of the expense report: status, expenses, receipts and current policy violations.",
      schema: z.object({}),
    },
  );

  const getReceiptText = tool(
    async ({ receiptId }) =>
      wrap("get_receipt_text", async () => {
        const r = await getReport(actor, reportId);
        if (receiptId) {
          const receipt = r.receipts.find((x) => x.id === receiptId);
          if (!receipt) throw new Error("Receipt not found on this report");
          if (!receipt.ocrText)
            throw new Error("No OCR text available for this receipt; ask the user for the details");
          return { receiptId, fileName: receipt.fileName, text: receipt.ocrText };
        }
        // No id: return the OCR text of every receipt on the report so the
        // agent always sees the latest extraction (a re-upload creates a new
        // receipt row; old ids keep their original stored text).
        const receipts = r.receipts.map((x) => ({
          receiptId: x.id,
          fileName: x.fileName,
          text: x.ocrText ?? null,
        }));
        if (receipts.every((x) => !x.text))
          throw new Error("No OCR text available for any receipt; ask the user for the details");
        return { receipts };
      }),
    {
      name: "get_receipt_text",
      description:
        "Get the OCR text extracted from uploaded receipt images. Call without arguments to get the text of ALL receipts on the report (recommended — always reflects the latest uploads); pass receiptId to read one specific receipt.",
      schema: z.object({
        receiptId: z
          .string()
          .optional()
          .describe("ID of a specific receipt; omit to get all receipts' text"),
      }),
    },
  );

  const createOrUpdateExpense = tool(
    async ({ expenseId, date, merchant, category, amount, description }) =>
      wrap("create_or_update_expense", async () => {
        const input = { date, merchant, category, amount, description };
        if (expenseId) return updateExpense(actor, expenseId, input, reportId);
        return createExpense(actor, reportId, input);
      }),
    {
      name: "create_or_update_expense",
      description:
        "Create a new expense or update an existing one. Amount must be a string with up to two decimals, e.g. \"12.50\".",
      schema: z.object({
        expenseId: z.string().optional().describe("ID of the expense to update; omit to create"),
        date: z.string().describe("Expense date in YYYY-MM-DD format"),
        merchant: z.string().describe("Merchant or vendor name"),
        category: z.enum(["MEALS", "TRAVEL", "LODGING", "TRANSPORT", "SUPPLIES", "OTHER"]),
        amount: z.string().describe("Amount with up to two decimals, e.g. \"12.50\""),
        description: z.string().optional(),
      }),
    },
  );

  const attachReceipt = tool(
    async ({ receiptId, expenseId }) =>
      wrap("attach_receipt", async () => attachReceiptService(actor, receiptId, expenseId, reportId)),
    {
      name: "attach_receipt",
      description:
        "Attach an uploaded receipt to an expense of the same report. One receipt can be attached to several expenses of that report (call once per expense).",
      schema: z.object({
        receiptId: z.string(),
        expenseId: z.string(),
      }),
    },
  );

  const checkPolicies = tool(
    async () =>
      wrap("check_policies", async () => {
        const r = await getReport(actor, reportId);
        return {
          violations: r.policyViolations,
          hasBlockingViolations: r.hasBlockingViolations,
        };
      }),
    {
      name: "check_policies",
      description:
        "Check the report against company expense policy. Run this before proposing submission and report the results to the user.",
      schema: z.object({}),
    },
  );

  const requestSubmitApproval = tool(
    async () =>
      wrap("request_submit_approval", async () => {
        const approval = await createApproval(actor, reportId, "SUBMIT_CLAIM", threadId);
        return {
          approvalId: approval.id,
          status: approval.status,
          nextStep:
            "Stop and tell the user to approve or reject this request in the UI. The report is submitted only after they approve.",
        };
      }),
    {
      name: "request_submit_approval",
      description:
        "Ask the user to approve submitting the report for manager review. Call this only when the report is complete and policy checks passed or were acknowledged.",
      schema: z.object({}),
    },
  );

  const requestAutomationApproval = tool(
    async () =>
      wrap("request_automation_approval", async () => {
        const approval = await createApproval(actor, reportId, "RUN_AUTOMATION", threadId);
        return {
          approvalId: approval.id,
          status: approval.status,
          nextStep:
            "Stop and tell the user to approve or reject the portal submission in the UI. The automated submission runs only after they approve.",
        };
      }),
    {
      name: "request_automation_approval",
      description:
        "Ask the user to approve submitting the approved claim to the reimbursement portal via browser automation. Only for APPROVED reports.",
      schema: z.object({}),
    },
  );

  return [
    getReportState,
    getReceiptText,
    createOrUpdateExpense,
    attachReceipt,
    checkPolicies,
    requestSubmitApproval,
    requestAutomationApproval,
  ];
}
