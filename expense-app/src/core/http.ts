import { NextResponse } from "next/server";
import { prisma } from "@/db";
import { readUserIdFromCookieHeader } from "@/core/session";
import type { Role } from "@prisma/client";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
};

export function jsonError(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function getSessionUser(request: Request): Promise<SessionUser | null> {
  const userId = readUserIdFromCookieHeader(request.headers.get("cookie"));
  if (!userId) return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true },
  });
  return user;
}

export async function requireUser(request: Request): Promise<SessionUser> {
  const user = await getSessionUser(request);
  if (!user) throw new HttpError(401, "Authentication required");
  return user;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function handleRouteError(error: unknown): NextResponse {
  if (error instanceof HttpError) return jsonError(error.status, error.message);
  console.error(error);
  return jsonError(500, "Internal server error");
}
