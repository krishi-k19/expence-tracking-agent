import { NextResponse } from "next/server";
import { getSessionUser, handleRouteError, jsonError } from "@/core/http";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return jsonError(401, "Authentication required");
    return NextResponse.json(user);
  } catch (error) {
    return handleRouteError(error);
  }
}
