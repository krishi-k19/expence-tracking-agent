import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { buildTools } from "@/agent/tools";
import { login } from "./helpers";
import type { SessionUser } from "@/core/http";

// The agent's write tools must only ever touch the report whose thread they
// belong to: an expense or receipt id from a DIFFERENT report is refused even
// when both reports belong to the same owner.
const prisma = new PrismaClient();
let alexUser: SessionUser;
let reportA: string; // the report the agent thread is attached to
let reportB: string; // a second report of the same owner
let expenseB: string;
let receiptB: string;
let expenseA: string;
let receiptA: string;
let receiptC: string; // on reportA, carries OCR text (a newer re-upload)

// The tools are a union of LangChain tool classes; for the test only the
// string-returning invoke matters.
type InvokableTool = { invoke: (args: Record<string, unknown>) => Promise<string> };

function toolByName(name: string, report: string = reportA): InvokableTool {
  const tools = buildTools(alexUser, report, null);
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`tool ${name} not found`);
  return found as unknown as InvokableTool;
}

async function invoke(
  name: string,
  args: Record<string, unknown>,
  report: string = reportA,
): Promise<{ ok: boolean; error?: string; result?: unknown }> {
  const raw = await toolByName(name, report).invoke(args);
  return JSON.parse(raw);
}

beforeAll(async () => {
  await login("alex@demo.dev");
  const u = await prisma.user.findUniqueOrThrow({ where: { email: "alex@demo.dev" } });
  alexUser = { id: u.id, email: u.email, name: u.name, role: u.role };

  const a = await prisma.expenseReport.create({ data: { employeeId: u.id, title: "Agent scope A" } });
  reportA = a.id;
  const b = await prisma.expenseReport.create({ data: { employeeId: u.id, title: "Agent scope B" } });
  reportB = b.id;

  const eA = await prisma.expense.create({
    data: { reportId: reportA, date: new Date("2026-12-01"), merchant: "A lunch", category: "MEALS", amount: new Prisma.Decimal("10.00") },
  });
  expenseA = eA.id;
  const eB = await prisma.expense.create({
    data: { reportId: reportB, date: new Date("2026-12-01"), merchant: "B lunch", category: "MEALS", amount: new Prisma.Decimal("10.00") },
  });
  expenseB = eB.id;

  const rA = await prisma.receipt.create({
    data: { reportId: reportA, storedPath: `agent-scope-${Date.now()}-a.png`, fileName: "a.png", mimeType: "image/png", sizeBytes: 1 },
  });
  receiptA = rA.id;
  const rB = await prisma.receipt.create({
    data: { reportId: reportB, storedPath: `agent-scope-${Date.now()}-b.png`, fileName: "b.png", mimeType: "image/png", sizeBytes: 1 },
  });
  receiptB = rB.id;
  const rC = await prisma.receipt.create({
    data: {
      reportId: reportA,
      storedPath: `agent-scope-${Date.now()}-c.png`,
      fileName: "receipt-reupload.jpeg",
      mimeType: "image/jpeg",
      sizeBytes: 1,
      ocrText: "SANTA CLARA #129\n17.99\n15.99\nSUBTOTAL  26.98",
    },
  });
  receiptC = rC.id;
});

afterAll(async () => {
  await prisma.receipt.deleteMany({ where: { reportId: { in: [reportA, reportB] } } });
  await prisma.expense.deleteMany({ where: { reportId: { in: [reportA, reportB] } } });
  await prisma.expenseReport.deleteMany({ where: { id: { in: [reportA, reportB] } } });
  await prisma.$disconnect();
});

describe("agent tool report scoping", () => {
  it("create_or_update_expense refuses an expense id from another report", async () => {
    const res = await invoke("create_or_update_expense", {
      expenseId: expenseB,
      date: "2026-12-02",
      merchant: "Hijacked",
      category: "MEALS",
      amount: "99.00",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not found on this report/);
    // The other report's expense is untouched.
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseB } });
    expect(stored.merchant).toBe("B lunch");
    expect(stored.amount.toFixed(2)).toBe("10.00");
  });

  it("create_or_update_expense still updates an expense of the current report", async () => {
    const res = await invoke("create_or_update_expense", {
      expenseId: expenseA,
      date: "2026-12-02",
      merchant: "A lunch renamed",
      category: "MEALS",
      amount: "12.50",
    });
    expect(res.ok).toBe(true);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expenseA } });
    expect(stored.merchant).toBe("A lunch renamed");
    expect(stored.amount.toFixed(2)).toBe("12.50");
  });

  it("attach_receipt refuses a receipt from another report", async () => {
    const res = await invoke("attach_receipt", { receiptId: receiptB, expenseId: expenseA });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not found on this report/);
    const stored = await prisma.receiptExpenseLink.findUnique({
      where: { receiptId_expenseId: { receiptId: receiptB, expenseId: expenseA } },
    });
    expect(stored).toBeNull();
  });

  it("attach_receipt refuses an expense from another report", async () => {
    const res = await invoke("attach_receipt", { receiptId: receiptA, expenseId: expenseB });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/same report|not found on this report/);
    const stored = await prisma.receiptExpenseLink.findUnique({
      where: { receiptId_expenseId: { receiptId: receiptA, expenseId: expenseB } },
    });
    expect(stored).toBeNull();
  });

  it("attach_receipt still attaches within the current report", async () => {
    const res = await invoke("attach_receipt", { receiptId: receiptA, expenseId: expenseA });
    expect(res.ok).toBe(true);
    const stored = await prisma.receiptExpenseLink.findUniqueOrThrow({
      where: { receiptId_expenseId: { receiptId: receiptA, expenseId: expenseA } },
    });
    expect(stored.expenseId).toBe(expenseA);
  });
});

describe("get_receipt_text", () => {
  it("without an id returns the text of every receipt on the report", async () => {
    const raw = await toolByName("get_receipt_text").invoke({});
    const res = JSON.parse(raw);
    expect(res.ok).toBe(true);
    expect(res.result.receipts).toHaveLength(2);
    const withText = res.result.receipts.find((r: { receiptId: string }) => r.receiptId === receiptC);
    expect(withText.text).toMatch(/17\.99/);
    expect(withText.fileName).toBe("receipt-reupload.jpeg");
    const withoutText = res.result.receipts.find((r: { receiptId: string }) => r.receiptId === receiptA);
    expect(withoutText.text).toBeNull();
  });

  it("with an id returns only that receipt (backwards compatible)", async () => {
    const res = await invoke("get_receipt_text", { receiptId: receiptC });
    expect(res.ok).toBe(true);
    const single = res.result as { receiptId: string; text: string };
    expect(single.receiptId).toBe(receiptC);
    expect(single.text).toMatch(/SUBTOTAL  26\.98/);
  });

  it("without an id errors when no receipt on the report has OCR text", async () => {
    const res = await invoke("get_receipt_text", {}, reportB);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/No OCR text available/);
  });
});
