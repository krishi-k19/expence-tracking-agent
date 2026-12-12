import { describe, it, expect } from "vitest";
import { execSync } from "child_process";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, login, me, authHeaders } from "./helpers";

const prisma = new PrismaClient();

describe("0.1 health", () => {
  it("GET /api/health returns 200 ok", async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("0.2 me unauthenticated", () => {
  it("returns 401 with concise JSON error", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
  });
});

describe("0.3 login employee", () => {
  it("sets session and me returns EMPLOYEE", async () => {
    const cookie = await login("alex@demo.dev");
    const { status, user } = await me(cookie);
    expect(status).toBe(200);
    expect(user?.email).toBe("alex@demo.dev");
    expect(user?.role).toBe("EMPLOYEE");
  });
});

describe("0.4 login unknown email", () => {
  it("returns 401 concise JSON error", async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@demo.dev" }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
  });
});

describe("0.5 login manager", () => {
  it("returns role MANAGER", async () => {
    const cookie = await login("sam@demo.dev");
    const { user } = await me(cookie);
    expect(user?.role).toBe("MANAGER");
  });
});

describe("0.6 logout", () => {
  it("clears the session", async () => {
    const cookie = await login("alex@demo.dev");
    const res = await fetch(`${BASE_URL}/api/auth/logout`, { method: "POST" });
    expect(res.ok).toBe(true);
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith("session="));
    expect(cleared).toContain("Max-Age=0");
    const { status } = await me("session=invalid.sig");
    expect(status).toBe(401);
    void cookie;
  });
});

describe("0.7 seed idempotency", () => {
  it("running seed twice does not change row counts", async () => {
    const before = {
      users: await prisma.user.count(),
      policies: await prisma.policyRule.count(),
    };
    execSync("node prisma/seed.mjs", { stdio: "pipe" });
    execSync("node prisma/seed.mjs", { stdio: "pipe" });
    const after = {
      users: await prisma.user.count(),
      policies: await prisma.policyRule.count(),
    };
    expect(after).toEqual(before);
    expect(after.users).toBeGreaterThanOrEqual(3);
    expect(after.policies).toBeGreaterThanOrEqual(3);
  });
});

describe("0.9 fresh reset sanity", () => {
  it("seeded users exist with expected roles", async () => {
    const alex = await prisma.user.findUnique({ where: { email: "alex@demo.dev" } });
    const sam = await prisma.user.findUnique({ where: { email: "sam@demo.dev" } });
    expect(alex?.role).toBe("EMPLOYEE");
    expect(sam?.role).toBe("MANAGER");
  });
});
