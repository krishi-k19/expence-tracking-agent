import { chromium } from "playwright";

const APP = process.env.APP_URL ?? "http://app:3000";
const PORTAL = process.env.PORTAL_URL ?? "http://portal:3001";
const TOKEN = process.env.AUTOMATION_TOKEN ?? "dev-automation-token";
const POLL_MS = Number(process.env.POLL_MS ?? 5000);
const DATA_DIR = process.env.DATA_DIR ?? "/data";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function claimRun() {
  const res = await fetch(`${APP}/api/automation/claim`, {
    method: "POST",
    headers: { "x-automation-token": TOKEN },
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`claim failed: ${res.status}`);
  return res.json();
}

// Result reporting must never take the worker down: every outcome is logged,
// nothing is rethrown. A rejected/failed result leaves the run to the lease
// requeue, and the worker keeps polling.
async function postResult(runId, attemptId, body) {
  let res;
  try {
    res = await fetch(`${APP}/api/automation/${runId}/result`, {
      method: "POST",
      headers: { "x-automation-token": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, attemptId }),
    });
  } catch (e) {
    console.error(`run ${runId}: result post network error (${e.message}) — lease will requeue the run if unresolved`);
    return;
  }
  if (res.ok) {
    console.log(`run ${runId}: result recorded (${body.status})`);
  } else if (res.status === 409) {
    const detail = await res.text().catch(() => "");
    console.log(`run ${runId}: result rejected (409) — ${detail || "run no longer owned by this attempt"}; portal claim is deduplicated, nothing to redo`);
  } else {
    console.error(`run ${runId}: result post failed (${res.status}) — lease will requeue the run if unresolved`);
  }
}

async function fillPortal(run) {
  const { report } = run;
  const browser = await chromium.launch();
  const log = [];
  try {
    const page = await browser.newPage();
    log.push(`goto ${PORTAL}`);
    await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
    await page.getByTestId("reportId").fill(report.reportId);
    await page.getByTestId("employeeName").fill(report.employeeName);
    await page.getByTestId("title").fill(report.title);
    await page.getByTestId("total").fill(report.total);
    await page.getByTestId("itemCount").fill(String(report.itemCount));
    log.push("form filled");
    await page.getByTestId("submit").click();
    await page.getByTestId("confirmation").waitFor({ timeout: 10000 });
    const confirmation = await page.getByTestId("confirmation").textContent();
    log.push(`portal says: ${confirmation?.trim()}`);
    const screenshotPath = `${run.id}.png`;
    await page.screenshot({ path: `${DATA_DIR}/${screenshotPath}`, fullPage: true });
    log.push("screenshot saved");
    return { status: "SUCCESS", log: log.join("\n"), screenshotPath };
  } finally {
    await browser.close();
  }
}

console.log("automation worker started");
while (true) {
  let run = null;
  try {
    run = await claimRun();
  } catch (e) {
    console.error("claim error:", e.message);
  }
  if (!run) {
    await sleep(POLL_MS);
    continue;
  }
  console.log(`claimed run ${run.id} (attempt ${run.attemptId})`);
  try {
    const result = await fillPortal(run);
    console.log(`run ${run.id}: ${result.status}`);
    await postResult(run.id, run.attemptId, result);
  } catch (e) {
    console.error(`run ${run.id}: FAILED`, e.message);
    await postResult(run.id, run.attemptId, { status: "FAILED", log: String(e?.stack ?? e) });
  }
  await sleep(1000);
}
