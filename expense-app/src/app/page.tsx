"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Me = { id: string; name: string; role: "EMPLOYEE" | "MANAGER" };
type QueueItem = {
  id: string;
  title: string;
  employee: { name: string; email: string };
  submittedAt: string | null;
  expenseCount: number;
  total: string;
  warnings: string[];
};
type ReportRow = {
  id: string;
  title: string;
  status: string;
  employee?: { name: string; email: string };
  _count: { expenses: number; receipts: number };
};

type ManagerTab = "pending" | "decided";

export default function Home() {
  const router = useRouter();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [rows, setRows] = useState<(QueueItem | ReportRow)[]>([]);
  const [decided, setDecided] = useState<ReportRow[]>([]);
  const [managerTab, setManagerTab] = useState<ManagerTab>("pending");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const meRes = await fetch("/api/auth/me");
      if (meRes.status === 401) {
        router.push("/login");
        return;
      }
      if (!meRes.ok) {
        setLoadState("error");
        return;
      }
      const meData: Me = await meRes.json();
      setMe(meData);
      if (meData.role === "MANAGER") {
        // Managers get two views: the live queue of submitted reports and
        // the archive of already-decided ones.
        const [queueRes, allRes] = await Promise.all([
          fetch("/api/manager/queue"),
          fetch("/api/reports"),
        ]);
        if (!queueRes.ok || !allRes.ok) {
          setLoadState("error");
          return;
        }
        const queue: QueueItem[] = await queueRes.json();
        const all: ReportRow[] = await allRes.json();
        setRows(queue);
        setDecided(all.filter((r) => r.status === "APPROVED" || r.status === "REJECTED"));
      } else {
        const listRes = await fetch("/api/reports");
        if (!listRes.ok) {
          setLoadState("error");
          return;
        }
        setRows(await listRes.json());
      }
      setLoadState("ready");
    } catch {
      // Network failure: show an error with a retry instead of hanging.
      setLoadState("error");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createReport(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    let res: Response;
    try {
      res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
    } catch {
      setError("Network error — could not create the report. Check your connection and try again");
      return;
    }
    if (res.ok) {
      setTitle("");
      load();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error ?? "Could not create report");
    }
  }

  if (loadState === "loading") {
    return (
      <main>
        <p data-testid="home-loading"><span className="spinner" />Loading…</p>
      </main>
    );
  }
  if (loadState === "error" || !me) {
    return (
      <main>
        <h1>Something went wrong</h1>
        <p data-testid="home-error">Your reports could not be loaded. Check your connection and try again.</p>
        <button data-testid="home-retry" onClick={load}>
          Retry
        </button>
      </main>
    );
  }

  return (
    <main>
      <h1>{me.role === "MANAGER" ? "Review queue" : "My expense reports"}</h1>
      <p>
        Signed in as {me.name} ({me.role}){" "}
        <button onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }}>
          Sign out
        </button>
      </p>

      {me.role === "MANAGER" ? (
        <>
          <div className="tabs" role="tablist" aria-label="Review views">
            <button
              role="tab"
              aria-selected={managerTab === "pending"}
              className={`tab${managerTab === "pending" ? " active" : ""}`}
              onClick={() => setManagerTab("pending")}
            >
              Pending review <span className="tab-count">{rows.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={managerTab === "decided"}
              className={`tab${managerTab === "decided" ? " active" : ""}`}
              onClick={() => setManagerTab("decided")}
            >
              Decided <span className="tab-count">{decided.length}</span>
            </button>
          </div>

          {managerTab === "pending" && (
            <div role="tabpanel" aria-label="Pending review">
              <ul className="report-list">
                {rows.map((r: any) => (
                  <li key={r.id} className="queue-item">
                    <a href={`/reports/${r.id}`}>
                      <span>
                        <strong>{r.title}</strong>
                        <span className="muted"> — {r.employee.name}</span>
                        <span className="queue-meta">
                          {r.expenseCount} expense{r.expenseCount === 1 ? "" : "s"} · {r.total}
                          {r.warnings.length > 0 && (
                            <span className="warn-chip"> ⚠ {r.warnings.length} warning{r.warnings.length === 1 ? "" : "s"}</span>
                          )}
                        </span>
                      </span>
                      <span className="arrow">→</span>
                    </a>
                  </li>
                ))}
              </ul>
              {rows.length === 0 && <p className="muted">Nothing waiting for review.</p>}
            </div>
          )}

          {managerTab === "decided" && (
            <div role="tabpanel" aria-label="Decided reports">
              <ul className="report-list">
                {decided.map((r) => (
                  <li key={r.id} className="queue-item">
                    <a href={`/reports/${r.id}`}>
                      <span>
                        <strong>{r.title}</strong>
                        {r.employee && <span className="muted"> — {r.employee.name}</span>}
                        {" "}
                        <span className={`status-badge status-${r.status}`}>({r.status})</span>
                      </span>
                      <span className="arrow">→</span>
                    </a>
                  </li>
                ))}
              </ul>
              {decided.length === 0 && <p className="muted">No decisions yet.</p>}
            </div>
          )}
        </>
      ) : (
        <>
          <form onSubmit={createReport}>
            <label htmlFor="report-title">Report title</label>{" "}
            <input
              id="report-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Report title"
              required
            />
            <button type="submit">New report</button>
            {error && <p role="alert">{error}</p>}
          </form>

          <ul className="report-list">
            {rows.map((r: any) => (
              <li key={r.id}>
                <a href={`/reports/${r.id}`}>
                  <span>
                    <strong>{r.title}</strong>{" "}
                    <span className={`status-badge status-${r.status}`}>({r.status})</span>
                  </span>
                  <span className="arrow">→</span>
                </a>
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p className="muted">Nothing here.</p>}
        </>
      )}
    </main>
  );
}
