import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const BASE = process.env.VIBER_BASE_URL ?? "https://inference.hackersquad.io/v1";
const KEY = process.env.VIBER_API_KEY ?? "";
const MODEL = process.env.VIBER_MODEL ?? "viber-1";

if (!KEY) {
  console.error("VIBER_API_KEY missing");
  process.exit(2);
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

async function chat(body) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, ...body }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`non-JSON response (${res.status}): ${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

async function probeChat() {
  const json = await chat({
    messages: [{ role: "user", content: "Reply with exactly: PROBE_OK" }],
  });
  const content = json.choices?.[0]?.message?.content ?? "";
  record("chat", content.includes("PROBE_OK"), content.trim().slice(0, 80));
}

async function probeTools() {
  const json = await chat({
    messages: [
      { role: "user", content: "What is the weather in Paris? Use the provided tool." },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "get_weather",
          description: "Get current weather for a city",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      },
    ],
    tool_choice: "auto",
  });
  const calls = json.choices?.[0]?.message?.tool_calls ?? [];
  const ok = calls.length > 0 && calls[0]?.function?.name === "get_weather";
  record("tools", ok, ok ? `called ${calls[0].function.name}(${calls[0].function.arguments})` : JSON.stringify(json.choices?.[0] ?? json).slice(0, 200));
}

async function probeStructured() {
  const json = await chat({
    messages: [
      {
        role: "user",
        content: "Extract: 'Lunch at Kebab Palace cost 23.40 on 2026-12-01'. Respond as JSON.",
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "expense",
        strict: true,
        schema: {
          type: "object",
          properties: {
            merchant: { type: "string" },
            amount: { type: "string" },
            date: { type: "string" },
          },
          required: ["merchant", "amount", "date"],
          additionalProperties: false,
        },
      },
    },
  });
  const raw = json.choices?.[0]?.message?.content ?? "";
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) parsed = JSON.parse(m[0]);
  }
  const ok = parsed?.merchant === "Kebab Palace" && parsed?.amount === "23.40";
  record("structured", ok, JSON.stringify(parsed));
}

async function probeVision() {
  const b64 = readFileSync("scripts/probe-receipt.png").toString("base64");
  const json = await chat({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Extract the total amount from this receipt. Respond with JSON {\"total\": \"<digits.decimals>\"} only." },
          { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        ],
      },
    ],
  });
  const raw = json.choices?.[0]?.message?.content ?? "";
  let total = null;
  try {
    total = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? raw).total;
  } catch {}
  record("vision", total === "12.50", `total=${total ?? "unparsed"} raw=${raw.trim().slice(0, 80)}`);
}

await probeChat();
await probeTools();
await probeStructured();
await probeVision();

const allOk = results.every((r) => r.ok);
mkdirSync("docs", { recursive: true });
writeFileSync(
  "docs/viber-probe.md",
  `# Viber API probe (${new Date().toISOString()})\n\nmodel: ${MODEL}\nbase: ${BASE}\n\n` +
    results.map((r) => `- ${r.ok ? "PASS" : "FAIL"} **${r.name}** — ${r.detail}`).join("\n") +
    `\n\nOverall: ${allOk ? "ALL PASS" : "FAILURES PRESENT"}\n`,
);
console.log(allOk ? "PROBE: ALL PASS" : "PROBE: FAILURES PRESENT");
process.exit(allOk ? 0 : 1);
