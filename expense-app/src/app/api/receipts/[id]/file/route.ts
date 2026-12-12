import { NextResponse } from "next/server";
import { requireUser, handleRouteError } from "@/core/http";
import { getReceiptFile } from "@/core/services/receipts";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  try {
    const user = await requireUser(request);
    const { id } = await params;
    const file = await getReceiptFile(user, id);
    return new NextResponse(new Uint8Array(file.data), {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Length": String(file.sizeBytes),
        "Content-Disposition": `inline; filename="${file.fileName.replace(/"/g, "")}"`,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
