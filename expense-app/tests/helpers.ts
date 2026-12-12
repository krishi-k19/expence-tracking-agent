import type { SessionUser } from "@/core/http";

export const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3000";

export async function login(email: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status}`);
  return getCookie(res);
}

export function getCookie(res: Response): string {
  const setCookie = res.headers.getSetCookie();
  const session = setCookie.find((c) => c.startsWith("session="));
  if (!session) throw new Error("no session cookie returned");
  return session.split(";")[0];
}

export function authHeaders(cookie: string): Record<string, string> {
  return { Cookie: cookie };
}

// fetch with a hard abort deadline: a stalled request fails fast and clearly
// instead of hanging until the test timeout.
export function fetchT(url: string, init: RequestInit = {}, ms = 15000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

export async function me(cookie: string): Promise<{ status: number; user?: SessionUser }> {
  const res = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders(cookie) });
  return { status: res.status, user: res.ok ? await res.json() : undefined };
}

// Confirm every expense of a report that is not confirmed yet. Submission —
// manual or via the agent's approval — requires each expense to carry the
// employee's confirmation checkbox.
export async function confirmAllExpenses(reportId: string, cookie: string): Promise<void> {
  const res = await fetchT(`${BASE_URL}/api/reports/${reportId}`, { headers: authHeaders(cookie) });
  if (!res.ok) throw new Error(`cannot load report ${reportId}: ${res.status}`);
  const report = await res.json();
  for (const expense of report.expenses as { id: string; confirmedAt: string | null }[]) {
    if (expense.confirmedAt) continue;
    const conf = await fetchT(`${BASE_URL}/api/expenses/${expense.id}/confirm`, {
      method: "POST",
      headers: { ...authHeaders(cookie), "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true }),
    });
    if (!conf.ok) throw new Error(`confirm failed for ${expense.id}: ${conf.status}`);
  }
}
