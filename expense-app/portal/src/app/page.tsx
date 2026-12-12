import { PortalStorageUnavailableError, readClaims } from "@/lib/claims";

export const dynamic = "force-dynamic";

type Claim = {
  reportId: string;
  employeeName: string;
  title: string;
  total: string;
  itemCount: number;
  submittedAt: string;
};

export default async function ClaimForm({
  searchParams,
}: {
  searchParams: Promise<{ submitted?: string; duplicate?: string }>;
}) {
  const { submitted, duplicate } = await searchParams;
  let claims: Claim[] = [];
  let storagePaused = false;
  try {
    claims = await readClaims();
  } catch (e) {
    if (e instanceof PortalStorageUnavailableError) storagePaused = true;
    else throw e;
  }
  return (
    <main>
      <h1>Company Reimbursement Portal</h1>
      {storagePaused && (
        <p role="alert" data-testid="storage-paused">
          Claim storage is corrupt or unreadable — submissions are paused until recovery.
        </p>
      )}
      {submitted && (
        <p role="status" data-testid="confirmation">
          {duplicate
            ? `Claim already submitted for this report — no duplicate created: ${submitted}`
            : `Claim submitted: ${submitted}`}
        </p>
      )}
      <form action="/api/claims" method="post">
        <label htmlFor="claim-report-id">Report ID</label>
        <input id="claim-report-id" name="reportId" placeholder="Report ID" required data-testid="reportId" />
        <label htmlFor="claim-employee-name">Employee name</label>
        <input id="claim-employee-name" name="employeeName" placeholder="Employee name" required data-testid="employeeName" />
        <label htmlFor="claim-title">Report title</label>
        <input id="claim-title" name="title" placeholder="Report title" required data-testid="title" />
        <label htmlFor="claim-total">Total amount</label>
        <input id="claim-total" name="total" placeholder="Total amount" required data-testid="total" />
        <label htmlFor="claim-item-count">Number of items</label>
        <input id="claim-item-count" name="itemCount" placeholder="Number of items" required data-testid="itemCount" />
        <button type="submit" data-testid="submit">Submit claim</button>
      </form>

      <h2>Submitted claims</h2>
      <ul data-testid="claims-list">
        {claims.map((c: Claim, i: number) => (
          <li key={i}>
            {c.reportId}: {c.employeeName} — {c.title} — {c.total} ({c.itemCount} items)
          </li>
        ))}
      </ul>
    </main>
  );
}
