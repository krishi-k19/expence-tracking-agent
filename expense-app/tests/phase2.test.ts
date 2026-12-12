import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, authHeaders, confirmAllExpenses } from "./helpers";

const prisma = new PrismaClient();

let alex: string;
let sam: string;

type ApiRes = { status: number; body: any };

async function api(method: string, path: string, cookie: string, json?: unknown): Promise<ApiRes> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { ...authHeaders(cookie), ...(json ? { "Content-Type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  alex = await login("alex@demo.dev");
  sam = await login("sam@demo.dev");
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function submittedReport(title: string): Promise<string> {
  const r = await api("POST", "/api/reports", alex, { title });
  expect(r.status).toBe(201);
  await api("POST", `/api/reports/${r.body.id}/expenses`, alex, {
    date: "2026-12-01",
    merchant: "Lunch",
    category: "MEALS",
    amount: "20.00",
  });
  await confirmAllExpenses(r.body.id, alex);
  const sub = await api("POST", `/api/reports/${r.body.id}/submit`, alex);
  expect(sub.status).toBe(200);
  return r.body.id;
}

describe("manager queue", () => {
  it("2.1 lists only SUBMITTED reports for managers", async () => {
    const id = await submittedReport("Queue check");
    const { status, body } = await api("GET", "/api/manager/queue", sam);
    expect(status).toBe(200);
    const entry = body.find((q: any) => q.id === id);
    expect(entry).toBeDefined();
    expect(entry.total).toBe("20.00");
    expect(entry.expenseCount).toBe(1);
    await api("POST", "/api/reports", alex, { title: "Not submitted" });
    const stillDraft = body.find((q: any) => q.title === "Not submitted");
    expect(stillDraft).toBeUndefined();
  });

  it("blocks employees from the queue", async () => {
    const { status } = await api("GET", "/api/manager/queue", alex);
    expect(status).toBe(403);
  });
});

describe("manager decisions", () => {
  it("2.3 approves with decidedBy recorded", async () => {
    const id = await submittedReport("Approve me");
    const { status, body } = await api("POST", `/api/reports/${id}/decision`, sam, {
      decision: "APPROVED",
    });
    expect(status).toBe(200);
    expect(body.status).toBe("APPROVED");
    const samUser = await prisma.user.findUnique({ where: { email: "sam@demo.dev" } });
    expect(body.decidedById).toBe(samUser!.id);
  });

  it("2.4 rejects rejection without a note", async () => {
    const id = await submittedReport("No note reject");
    const { status } = await api("POST", `/api/reports/${id}/decision`, sam, {
      decision: "REJECTED",
    });
    expect(status).toBe(422);
  });

  it("2.5 rejection with note stores the note", async () => {
    const id = await submittedReport("Reject with note");
    const { status, body } = await api("POST", `/api/reports/${id}/decision`, sam, {
      decision: "REJECTED",
      note: "Merchant unclear",
    });
    expect(status).toBe(200);
    expect(body.status).toBe("REJECTED");
    expect(body.decisionNote).toBe("Merchant unclear");
  });

  it("2.6 blocks employees from deciding", async () => {
    const id = await submittedReport("Employee decide");
    const { status } = await api("POST", `/api/reports/${id}/decision`, alex, {
      decision: "APPROVED",
    });
    expect(status).toBe(403);
  });

  it("2.7 blocks deciding twice", async () => {
    const id = await submittedReport("Double decide");
    const first = await api("POST", `/api/reports/${id}/decision`, sam, { decision: "APPROVED" });
    expect(first.status).toBe(200);
    const second = await api("POST", `/api/reports/${id}/decision`, sam, { decision: "APPROVED" });
    expect(second.status).toBe(409);
  });
});

describe("2.8 full loop", () => {
  it("create -> submit -> reject -> reopen -> edit -> resubmit -> approve", async () => {
    const { body: r } = await api("POST", "/api/reports", alex, { title: "Full loop" });
    const id = r.id;
    await api("POST", `/api/reports/${id}/expenses`, alex, {
      date: "2026-12-01",
      merchant: "Taxi",
      category: "TRANSPORT",
      amount: "18.00",
    });
    await confirmAllExpenses(id, alex);
    expect((await api("POST", `/api/reports/${id}/submit`, alex)).status).toBe(200);
    expect(
      (await api("POST", `/api/reports/${id}/decision`, sam, { decision: "REJECTED", note: "Wrong date" })).status,
    ).toBe(200);
    expect((await api("POST", `/api/reports/${id}/reopen`, alex)).status).toBe(200);
    const exp = (await api("GET", `/api/reports/${id}`, alex)).body.expenses[0];
    expect(
      (await api("PATCH", `/api/expenses/${exp.id}`, alex, { date: "2026-12-02" })).status,
    ).toBe(200);
    // The edit cleared the confirmation; it must be re-checked before resubmitting.
    await confirmAllExpenses(id, alex);
    expect((await api("POST", `/api/reports/${id}/submit`, alex)).status).toBe(200);
    const final = await api("POST", `/api/reports/${id}/decision`, sam, { decision: "APPROVED" });
    expect(final.status).toBe(200);
    expect(final.body.status).toBe("APPROVED");
  });
});
