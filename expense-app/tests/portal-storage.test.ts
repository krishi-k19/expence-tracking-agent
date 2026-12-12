import { describe, it, expect, afterAll, beforeEach } from "vitest";
import { mkdir, rm, readFile, writeFile, readdir } from "fs/promises";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { randomUUID } from "crypto";
import { readClaims, saveClaim, PortalStorageUnavailableError } from "../portal/src/lib/claims";

// Dedicated temporary directory: each run gets its own empty storage, never
// the portal's real data volume.
const storageDir = mkdtempSync(path.join(tmpdir(), "portal-storage-test-"));
process.env.PORTAL_DATA_DIR = storageDir;

beforeEach(async () => {
  await rm(storageDir, { recursive: true, force: true });
  await mkdir(storageDir, { recursive: true });
});

afterAll(async () => {
  await rm(storageDir, { recursive: true, force: true });
});

function claim(reportId: string, title = "Trip") {
  return {
    reportId,
    employeeName: "Alex Employee",
    title,
    total: "5.00",
    itemCount: 1,
    submittedAt: new Date().toISOString(),
  };
}

describe("portal claim storage durability", () => {
  it("saves a claim and enforces one claim per report", async () => {
    const id = `stor-${randomUUID()}`;
    expect(await saveClaim(claim(id, "first"))).toBe("created");
    expect(await saveClaim(claim(id, "second"))).toBe("duplicate");

    const claims = await readClaims();
    expect(claims).toHaveLength(1);
    expect(claims[0].title).toBe("first");
  });

  it("the stored file is complete JSON after every write (atomic publish)", async () => {
    const id = `stor-${randomUUID()}`;
    await saveClaim(claim(id));
    const raw = await readFile(path.join(storageDir, "claims.json"), "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
    const leftovers = (await readdir(storageDir)).filter((f) => f.includes(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  it("parallel saves for different reports all land", async () => {
    const ids = Array.from({ length: 5 }, () => `stor-${randomUUID()}`);
    const outcomes = await Promise.all(ids.map((id) => saveClaim(claim(id, `c-${id}`))));
    expect(outcomes.every((o) => o === "created")).toBe(true);
    expect(await readClaims()).toHaveLength(5);
  });

  it("a leftover temp file from an interrupted write is ignored", async () => {
    const id = `stor-${randomUUID()}`;
    await saveClaim(claim(id, "survivor"));
    await writeFile(path.join(storageDir, "claims.json.tmp-999-deadbeef"), "{ definitely not json");

    const claims = await readClaims();
    expect(claims).toHaveLength(1);
    expect(claims[0].title).toBe("survivor");

    expect(await saveClaim(claim(`stor-${randomUUID()}`))).toBe("created");
    expect(await readClaims()).toHaveLength(2);
  });

  it("corrupt storage pauses claims without touching the damaged file", async () => {
    const id = `stor-${randomUUID()}`;
    await saveClaim(claim(id, "before corruption"));
    const dataFile = path.join(storageDir, "claims.json");

    // Simulate an interrupted legacy (non-atomic) write: truncated JSON.
    const corrupt = '{"reportId": "trunc';
    await writeFile(dataFile, corrupt, "utf8");

    await expect(readClaims()).rejects.toBeInstanceOf(PortalStorageUnavailableError);
    await expect(saveClaim(claim(`stor-${randomUUID()}`))).rejects.toBeInstanceOf(
      PortalStorageUnavailableError,
    );

    // The damaged bytes stay in place untouched — an operator can recover
    // them; nothing overwrites or resets the history.
    expect(await readFile(dataFile, "utf8")).toBe(corrupt);
    expect((await readdir(storageDir)).filter((f) => f.includes(".corrupt-"))).toEqual([]);
  });

  it("unreadable storage (read error other than a missing file) also pauses claims", async () => {
    // A directory where the data file should be makes readFile fail with
    // EISDIR (works even when running as root, unlike permission bits).
    await mkdir(path.join(storageDir, "claims.json"));

    await expect(readClaims()).rejects.toBeInstanceOf(PortalStorageUnavailableError);
    await expect(saveClaim(claim(`stor-${randomUUID()}`))).rejects.toBeInstanceOf(
      PortalStorageUnavailableError,
    );
  });

  it("recovery restores duplicate protection without resetting history", async () => {
    const id = `stor-${randomUUID()}`;
    await saveClaim(claim(id, "original"));

    // Simulate corruption, then an operator recovering the file to its last
    // known good content (the bytes are still on disk).
    await writeFile(path.join(storageDir, "claims.json"), "{ broken", "utf8");
    await expect(readClaims()).rejects.toBeInstanceOf(PortalStorageUnavailableError);
    await writeFile(
      path.join(storageDir, "claims.json"),
      JSON.stringify([claim(id, "original")], null, 2),
      "utf8",
    );

    // After recovery the old history is intact and still deduplicates.
    expect(await saveClaim(claim(id, "after recovery"))).toBe("duplicate");
    const claims = await readClaims();
    expect(claims).toHaveLength(1);
    expect(claims[0].title).toBe("original");
  });
});

describe("portal claim validation", () => {
  // Through the live portal's HTTP endpoint (the same one the worker's form
  // posts to), so validation is exercised where it runs in production.
  const portal = process.env.PORTAL_URL ?? "http://localhost:3003";

  async function postClaim(fields: Record<string, string>): Promise<Response> {
    const data = new FormData();
    for (const [k, v] of Object.entries(fields)) data.append(k, v);
    // redirect: "manual" — a 303 would otherwise be followed to the
    // confirmation page (200) instead of being observed directly.
    return fetch(`${portal}/api/claims`, { method: "POST", body: data, redirect: "manual" });
  }

  const valid = (): Record<string, string> => ({
    reportId: `val-${randomUUID()}`,
    employeeName: "Alex Employee",
    title: "Validation",
    total: "5.00",
    itemCount: "1",
  });

  it("rejects non-positive and malformed monetary totals", async () => {
    for (const total of ["0", "0.00", "-5.00", "abc", "5.123", "", "1,50"]) {
      const res = await postClaim({ ...valid(), total });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("total");
    }
  });

  it("rejects zero, negative, fractional and non-numeric item counts", async () => {
    for (const itemCount of ["0", "-1", "1.5", "abc", ""]) {
      const res = await postClaim({ ...valid(), itemCount });
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("item count");
    }
  });

  it("accepts a valid positive claim", async () => {
    const res = await postClaim({ ...valid(), total: "129.90", itemCount: "3" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("submitted=");
  });
});
