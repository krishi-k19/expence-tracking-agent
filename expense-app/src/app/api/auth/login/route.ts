import { NextResponse } from "next/server";
import { findUserByEmail } from "@/core/services/auth";
import { createSessionToken, sessionCookie } from "@/core/session";
import { handleRouteError, jsonError } from "@/core/http";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email : "";
    if (!email || !email.includes("@")) {
      return jsonError(422, "A valid email is required");
    }
    const user = await findUserByEmail(email);
    if (!user) return jsonError(401, "No user with that email");
    return NextResponse.json(user, {
      headers: { "Set-Cookie": sessionCookie(createSessionToken(user.id)) },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
