import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { makeLlm } from "@/agent/llm";
import { buildTools } from "@/agent/tools";
import { SYSTEM_PROMPT } from "@/agent/prompts";
import type { SessionUser } from "@/core/http";

export async function runAgentGraph(
  actor: SessionUser,
  reportId: string,
  threadId: string | null,
  history: { role: string; content: string }[],
  userMessage: string,
): Promise<{ reply: string; toolNames: string[] }> {
  const llm = makeLlm();
  const agent = createReactAgent({
    llm,
    tools: buildTools(actor, reportId, threadId),
    prompt: SYSTEM_PROMPT,
  });

  const messages = [
    ...history.map((m) =>
      m.role === "ASSISTANT" ? new AIMessage(m.content) : new HumanMessage(m.content),
    ),
    new HumanMessage(userMessage),
  ];

  const result = await agent.invoke({ messages });
  const trace = result.messages;
  const toolNames = trace
    .filter((m: any) => Array.isArray(m.tool_calls))
    .flatMap((m: any) => m.tool_calls.map((c: any) => c.name));
  const finalAi = [...trace].reverse().find((m: any) => m.getType?.() === "ai" && m.content);
  return { reply: String(finalAi?.content ?? ""), toolNames };
}
