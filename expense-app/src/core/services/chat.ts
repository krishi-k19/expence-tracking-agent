import { prisma } from "@/db";
import { HttpError } from "@/core/http";
import type { SessionUser } from "@/core/http";
import { getReportOr404 } from "@/core/services/access";
import { runAgentGraph } from "@/agent/graph";

export async function getThread(actor: SessionUser, reportId: string) {
  const report = await getReportOr404(reportId);
  if (report.employeeId !== actor.id) {
    throw new HttpError(403, "Only the report owner can use the assistant on this report");
  }
  const thread = await prisma.agentThread.upsert({
    where: { reportId_userId: { reportId, userId: actor.id } },
    update: {},
    create: { reportId, userId: actor.id },
  });
  return thread;
}

export async function getHistory(actor: SessionUser, reportId: string) {
  const thread = await getThread(actor, reportId);
  const messages = await prisma.agentMessage.findMany({
    where: { threadId: thread.id },
    orderBy: { createdAt: "asc" },
    select: { id: true, role: true, content: true, meta: true, createdAt: true },
  });
  return { threadId: thread.id, messages };
}

export async function runTurn(actor: SessionUser, reportId: string, message: string) {
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed || trimmed.length > 4000) {
    throw new HttpError(422, "Message is required (1-4000 characters)");
  }
  const thread = await getThread(actor, reportId);

  const priorRows = await prisma.agentMessage.findMany({
    where: { threadId: thread.id },
    orderBy: { createdAt: "asc" },
    select: { role: true, content: true },
  });

  await prisma.agentMessage.create({
    data: { threadId: thread.id, role: "USER", content: trimmed },
  });

  const { reply, toolNames } = await runAgentGraph(
    actor,
    reportId,
    thread.id,
    priorRows.map((r) => ({ role: r.role, content: r.content })),
    trimmed,
  );

  await prisma.agentMessage.create({
    data: {
      threadId: thread.id,
      role: "ASSISTANT",
      content: reply,
      meta: { toolCalls: toolNames },
    },
  });

  return { threadId: thread.id, reply, toolNames };
}
