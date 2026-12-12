import { NextResponse } from "next/server";
import { PortalStorageUnavailableError, readClaims, saveClaim } from "@/lib/claims";

const PAUSED = {
  error:
    "Claim storage is corrupt or unreadable — claims are paused until recovery. No claim was accepted.",
};

// Money amounts: digits with an optional 1-2 decimal fraction, and strictly
// positive — a reimbursement of "0.00", "abc" or "5.123" is invalid input,
// not a zero-value claim.
const TOTAL_PATTERN = /^\d+(\.\d{1,2})?$/;

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "form data required" }, { status: 400 });
  const claim = {
    reportId: String(form.get("reportId") ?? ""),
    employeeName: String(form.get("employeeName") ?? ""),
    title: String(form.get("title") ?? ""),
    total: String(form.get("total") ?? "").trim(),
    itemCount: Number(form.get("itemCount") ?? 0),
    submittedAt: new Date().toISOString(),
  };
  if (!claim.reportId || !claim.employeeName || !claim.total) {
    return NextResponse.json({ error: "reportId, employeeName and total are required" }, { status: 422 });
  }
  if (!TOTAL_PATTERN.test(claim.total) || Number(claim.total) <= 0) {
    return NextResponse.json(
      { error: "total must be a positive amount with up to two decimals (e.g. 129.90)" },
      { status: 422 },
    );
  }
  // Positive whole number only: "1.5" and "0" items are not a valid claim.
  const itemCountRaw = String(form.get("itemCount") ?? "").trim();
  if (!/^\d+$/.test(itemCountRaw) || Number(itemCountRaw) <= 0) {
    return NextResponse.json({ error: "item count must be a positive whole number" }, { status: 422 });
  }
  claim.itemCount = Number(itemCountRaw);
  let outcome: "created" | "duplicate";
  try {
    outcome = await saveClaim(claim);
  } catch (e) {
    if (e instanceof PortalStorageUnavailableError) {
      return NextResponse.json(PAUSED, { status: 503 });
    }
    throw e;
  }
  const dup = outcome === "duplicate" ? "&duplicate=1" : "";
  return new NextResponse(null, {
    status: 303,
    headers: { Location: `/?submitted=${encodeURIComponent(claim.title)}${dup}` },
  });
}

export async function GET() {
  try {
    return NextResponse.json(await readClaims());
  } catch (e) {
    if (e instanceof PortalStorageUnavailableError) {
      return NextResponse.json(PAUSED, { status: 503 });
    }
    throw e;
  }
}
