import { mkdir, readFile, rename, writeFile } from "fs/promises";
import path from "path";

// Base directory is configurable so tests can use a dedicated temp directory.
const DATA_DIR = () => process.env.PORTAL_DATA_DIR ?? "/data";
const dataFile = () => path.join(DATA_DIR(), "claims.json");

export type Claim = {
  reportId: string;
  employeeName: string;
  title: string;
  total: string;
  itemCount: number;
  submittedAt: string;
};

// Raised when the claims file exists but cannot be trusted (corrupt or
// unreadable). Claims pause until an operator recovers the file — duplicate
// history is never reset, and nothing is written over damaged data.
export class PortalStorageUnavailableError extends Error {}

function isClaimArray(value: unknown): value is Claim[] {
  return (
    Array.isArray(value) &&
    value.every(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as Claim).reportId === "string" &&
        typeof (c as Claim).title === "string",
    )
  );
}

export async function readClaims(): Promise<Claim[]> {
  let raw: string;
  try {
    raw = await readFile(dataFile(), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return []; // fresh portal: no history yet
    throw new PortalStorageUnavailableError(`claims storage unreadable (${code})`);
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isClaimArray(parsed)) return parsed;
  } catch {
    throw new PortalStorageUnavailableError("claims storage corrupt (invalid JSON)");
  }
  throw new PortalStorageUnavailableError("claims storage corrupt (unexpected shape)");
}

// Claims are idempotent per report: a report is reimbursed once, no matter
// how many times a worker submits it (retries after crashes, repeated runs).
// Writes are serialized through a module-level promise chain (no concurrent
// read-modify-write) and published atomically: the payload is written to a
// temp file and renamed over the data file, so an interrupted write can never
// truncate or corrupt the stored claims — readers see either the complete
// previous state or the complete new state.
let writeChain: Promise<unknown> = Promise.resolve();

export async function saveClaim(claim: Claim): Promise<"created" | "duplicate"> {
  const write = writeChain.then(async () => {
    const claims = await readClaims(); // throws when storage is unavailable
    const existing = claims.find((c) => c.reportId === claim.reportId);
    if (existing) return "duplicate" as const;
    claims.push(claim);
    await mkdir(DATA_DIR(), { recursive: true });
    const tmp = `${dataFile()}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, JSON.stringify(claims, null, 2));
    await rename(tmp, dataFile());
    return "created" as const;
  });
  writeChain = write.catch(() => undefined);
  return write;
}
