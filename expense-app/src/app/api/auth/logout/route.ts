import { NextResponse } from "next/server";
import { clearedSessionCookie } from "@/core/session";

export async function POST() {
  return NextResponse.json({ ok: true }, {
    headers: { "Set-Cookie": clearedSessionCookie() },
  });
}
