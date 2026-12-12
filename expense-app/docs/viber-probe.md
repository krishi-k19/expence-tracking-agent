# Viber LLM capability probe

`scripts/probe-viber.mjs` exercises the Viber API (`VIBER_BASE_URL`,
`VIBER_MODEL`, `VIBER_API_KEY`) and writes the checklist below.

Results as of 2026-12-04 (model `viber-1`, the only model in `/v1/models`):

| capability         | result    | notes                                                       |
|--------------------|-----------|-------------------------------------------------------------|
| chat completion    | **PASS**  | plain and streamed; standard OpenAI-compatible payload      |
| tool-calling       | **PASS**  | parallel tool calls, correct JSON arguments                 |
| structured output  | near-pass | JSON mode honored but occasionally wraps in prose — parse defensively |
| vision / images    | **FAIL**  | "This HackerCode AI model does not accept image input"      |

Consequence: receipts cannot be sent to the model. OCR is done locally with
tesseract.js (`Receipt.ocrText`) and the agent structures the *text* via the
LLM (`get_receipt_text` tool).
