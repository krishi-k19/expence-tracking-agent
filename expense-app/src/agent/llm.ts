import { ChatOpenAI } from "@langchain/openai";

export function makeLlm() {
  const apiKey = process.env.VIBER_API_KEY;
  const baseURL = process.env.VIBER_BASE_URL ?? "https://inference.hackersquad.io/v1";
  const model = process.env.VIBER_MODEL ?? "viber-1";
  if (!apiKey) throw new Error("VIBER_API_KEY is not configured");
  return new ChatOpenAI({ model, temperature: 0, configuration: { baseURL, apiKey } });
}
