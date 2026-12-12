"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Me = { id: string; role: "EMPLOYEE" | "MANAGER" };
type Expense = {
  id: string;
  date: string;
  merchant: string;
  category: string;
  amount: string;
  description: string | null;
  confirmedAt: string | null;
  _count: { receipts: number };
};
type Receipt = {
  id: string;
  fileName: string;
  expenseLinks: { expense: { id: string; merchant: string; amount: string } }[];
};
type Report = {
  id: string;
  title: string;
  status: string;
  employeeId: string;
  decisionNote: string | null;
  expenses: Expense[];
  receipts: Receipt[];
  policyViolations: { ruleName: string; severity: string; message: string }[];
  hasBlockingViolations: boolean;
  approvals: { id: string; kind: string; status: string }[];
  automationRuns: { id: string; status: string; log: string | null; screenshotPath: string | null }[];
};
type ChatMsg = { id: string; role: string; content: string };

type LoadState = "loading" | "ready" | "forbidden" | "notfound" | "error";

const CATEGORIES = ["MEALS", "TRAVEL", "LODGING", "TRANSPORT", "SUPPLIES", "OTHER"];

export default function ReportPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [expense, setExpense] = useState({ date: "", merchant: "", category: "MEALS", amount: "" });
  const [editing, setEditing] = useState<{ id: string; date: string; merchant: string; category: string; amount: string } | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  // Optimistic confirmation state: the checkbox reflects the click instantly,
  // then is reconciled with the server after each load.
  const [confirmOverride, setConfirmOverride] = useState<Record<string, boolean>>({});
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Keep the newest chat message visible as the conversation grows.
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [chat.length, chatBusy]);

  async function load() {
    try {
      const res = await fetch(`/api/reports/${id}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (res.status === 403) {
        setLoadState("forbidden");
        return;
      }
      if (res.status === 404) {
        setLoadState("notfound");
        return;
      }
      // A server error is not the same as a missing report — it gets its own
      // state with a retry.
      if (!res.ok) {
        setLoadState("error");
        return;
      }
      const data: Report = await res.json();
      setReport(data);
      setTitleDraft(data.title);
      setConfirmOverride({});
      setLoadState("ready");
      const meRes = await fetch("/api/auth/me");
      if (meRes.ok) setMe(await meRes.json());
      const chatRes = await fetch(`/api/reports/${id}/chat`);
      if (chatRes.ok) setChat((await chatRes.json()).messages);
    } catch {
      // Network failure: offer recovery instead of a blank page.
      setLoadState("error");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Returns true only when the request succeeded, so forms can keep the
  // user's input on failure instead of clearing it.
  async function action(path: string, body?: unknown, method = "POST"): Promise<boolean> {
    setError("");
    setBusy(true);
    try {
      const res = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? `Request failed (${res.status})`);
        return false;
      }
      await load();
      return true;
    } catch {
      setError("Network error — please try again");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadState === "loading") {
    return (
      <main>
        <p data-testid="loading"><span className="spinner" />Loading report…</p>
      </main>
    );
  }
  if (loadState === "forbidden") {
    return (
      <main>
        <a href="/">← Back</a>
        <h1>Forbidden</h1>
        <p data-testid="forbidden">You do not have access to this report.</p>
      </main>
    );
  }
  if (loadState === "notfound") {
    return (
      <main>
        <a href="/">← Back</a>
        <h1>Not found</h1>
        <p data-testid="not-found">This report does not exist.</p>
      </main>
    );
  }
  if (loadState === "error") {
    return (
      <main>
        <a href="/">← Back</a>
        <h1>Something went wrong</h1>
        <p data-testid="load-error">The report could not be loaded. Check your connection and try again.</p>
        <button data-testid="retry" onClick={load}>
          Retry
        </button>
      </main>
    );
  }
  if (!report) return null;

  const isOwner = me?.id != null && report.employeeId === me.id;
  const canEdit = isOwner && report.status === "DRAFT";

  return (
    <main>
      <a href="/">← Back</a>
      <h1>
        <span data-testid="report-title">{report.title}</span>{" "}
        <small className={`status-badge status-${report.status}`}>({report.status})</small>
      </h1>

      {canEdit && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            // On success load() refreshes both the heading and the input.
            await action(`/api/reports/${report.id}`, { title: titleDraft }, "PATCH");
          }}
          style={{ marginBottom: "1rem" }}
        >
          <input
            data-testid="rename-input"
            aria-label="Report title"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            required
            maxLength={200}
          />{" "}
          <button data-testid="rename-save" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Rename"}
          </button>{" "}
          <button
            className="danger"
            data-testid="delete-report"
            type="button"
            disabled={busy}
            onClick={async () => {
              const ok = await action(`/api/reports/${report.id}`, undefined, "DELETE");
              if (ok) router.push("/");
            }}
          >
            Delete report
          </button>
        </form>
      )}
      {report.decisionNote && <p className="note">Manager note: {report.decisionNote}</p>}

      <h2>Expenses</h2>
      <table>
        <thead>
          <tr><th>Date</th><th>Merchant</th><th>Category</th><th>Amount</th><th>Receipts</th>{canEdit && <th>Confirmed</th>}{canEdit && <th></th>}</tr>
        </thead>
        <tbody>
          {report.expenses.map((e) =>
            editing?.id === e.id ? (
              <tr key={e.id}>
                <td colSpan={7}>
                  <form
                    data-testid="expense-edit-form"
                    onSubmit={async (ev) => {
                      ev.preventDefault();
                      const ok = await action(`/api/expenses/${e.id}`, {
                        date: editing.date,
                        merchant: editing.merchant,
                        category: editing.category,
                        amount: editing.amount,
                      }, "PATCH");
                      if (ok) setEditing(null);
                    }}
                  >
                    <input
                      data-testid="edit-date"
                      aria-label="Edit expense date"
                      type="date"
                      value={editing.date}
                      onChange={(ev) => setEditing({ ...editing, date: ev.target.value })}
                      required
                    />{" "}
                    <input
                      data-testid="edit-merchant"
                      aria-label="Edit merchant"
                      value={editing.merchant}
                      onChange={(ev) => setEditing({ ...editing, merchant: ev.target.value })}
                      required
                    />{" "}
                    <select
                      data-testid="edit-category"
                      aria-label="Edit category"
                      value={editing.category}
                      onChange={(ev) => setEditing({ ...editing, category: ev.target.value })}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>{" "}
                    <input
                      data-testid="edit-amount"
                      aria-label="Edit amount"
                      value={editing.amount}
                      onChange={(ev) => setEditing({ ...editing, amount: ev.target.value })}
                      required
                    />{" "}
                    <button data-testid="edit-save" type="submit" disabled={busy}>
                      {busy ? "Saving…" : "Save"}
                    </button>{" "}
                    <button type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </form>
                </td>
              </tr>
            ) : (
              <tr key={e.id} data-testid="expense-row">
                <td>{e.date.slice(0, 10)}</td>
                <td>{e.merchant}</td>
                <td>{e.category}</td>
                <td>{e.amount}</td>
                <td>{e._count.receipts}</td>
                {canEdit && (
                  <td>
                    <label>
                      <input
                        data-testid="confirm-expense"
                        type="checkbox"
                        checked={confirmOverride[e.id] ?? !!e.confirmedAt}
                        disabled={busy}
                        onChange={(ev) => {
                          const wanted = ev.target.checked;
                          setConfirmOverride((o) => ({ ...o, [e.id]: wanted }));
                          action(`/api/expenses/${e.id}/confirm`, { confirmed: wanted }, "POST").then((ok) => {
                            if (!ok) {
                              // Server refused: revert to its state.
                              setConfirmOverride((o) => {
                                const revert = { ...o };
                                delete revert[e.id];
                                return revert;
                              });
                            }
                          });
                        }}
                      />{" "}
                      correct
                    </label>
                  </td>
                )}
                {canEdit && (
                  <td>
                    <button
                      data-testid="expense-edit"
                      onClick={() =>
                        setEditing({
                          id: e.id,
                          date: e.date.slice(0, 10),
                          merchant: e.merchant,
                          category: e.category,
                          amount: e.amount,
                        })
                      }
                    >
                      Edit
                    </button>{" "}
                    <button
                      className="danger"
                      data-testid="expense-delete"
                      disabled={busy}
                      onClick={() => action(`/api/expenses/${e.id}`, undefined, "DELETE")}
                    >
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            ),
          )}
        </tbody>
      </table>

      <h2>Policy check</h2>
      {report.policyViolations.length === 0 && <p className="muted">No issues.</p>}
      <ul className="violations">
        {report.policyViolations.map((v, i) => (
          <li key={i}>
            <span className={`status-badge status-${v.severity === "BLOCK" ? "REJECTED" : "SUBMITTED"}`}>
              {v.severity}
            </span>{" "}
            {v.message}
          </li>
        ))}
      </ul>

      {canEdit && (
        <>
          <h2>Add expense</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await action(`/api/reports/${report.id}/expenses`, expense);
              // Keep the entered values when the server rejects the form.
              if (ok) setExpense({ date: "", merchant: "", category: "MEALS", amount: "" });
            }}
          >
            <input data-testid="expense-date" aria-label="Expense date" type="date" value={expense.date} onChange={(e) => setExpense({ ...expense, date: e.target.value })} required />
            <input data-testid="expense-merchant" aria-label="Merchant" placeholder="Merchant" value={expense.merchant} onChange={(e) => setExpense({ ...expense, merchant: e.target.value })} required />
            <select data-testid="expense-category" aria-label="Category" value={expense.category} onChange={(e) => setExpense({ ...expense, category: e.target.value })}>
              {CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <input data-testid="expense-amount" aria-label="Amount" placeholder="0.00" value={expense.amount} onChange={(e) => setExpense({ ...expense, amount: e.target.value })} required />
            <button data-testid="expense-add" type="submit" disabled={busy}>
              {busy ? "Adding…" : "Add"}
            </button>
          </form>
        </>
      )}

      <h2>Receipts</h2>
      {report.receipts.length === 0 && <p className="muted">No receipts.</p>}
      <ul data-testid="receipts" style={{ padding: 0 }}>
        {report.receipts.map((r) => (
          <li key={r.id} data-testid="receipt-item" className="receipt-item">
            <a data-testid="receipt-file" href={`/api/receipts/${r.id}/file`} target="_blank">{r.fileName}</a>{" "}
            <img data-testid="receipt-thumb" src={`/api/receipts/${r.id}/file`} alt={r.fileName} width={80} />
            {canEdit && (
              <>
                {" "}
                {(r.expenseLinks.length > 0 || null) && (
                  <span className="muted">
                    covers: {r.expenseLinks.map((l) => `${l.expense.merchant} ${l.expense.amount}`).join(", ")}
                  </span>
                )}
                <select
                  aria-label={`Attach ${r.fileName} to an expense`}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) action(`/api/receipts/${r.id}/attach`, { expenseId: e.target.value });
                  }}
                >
                  <option value="">— also attach to expense —</option>
                  {report.expenses.map((e) => (
                    <option key={e.id} value={e.id}>{e.merchant} {e.amount}</option>
                  ))}
                </select>{" "}
                <button className="danger" onClick={() => action(`/api/receipts/${r.id}`, undefined, "DELETE")}>Delete</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            const form = new FormData();
            form.append("file", file);
            setError("");
            setBusy(true);
            try {
              const res = await fetch(`/api/reports/${report.id}/receipts`, { method: "POST", body: form });
              if (!res.ok) {
                const data = await res.json().catch(() => null);
                setError(data?.error ?? "Upload failed");
              } else {
                setFile(null);
              }
              await load();
            } catch {
              // Keep the chosen file so the upload can be retried.
              setError("Network error — please try again");
              setBusy(false);
              return;
            }
            setBusy(false);
          }}
        >
          <input data-testid="receipt-upload" type="file" accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          <button type="submit" disabled={busy}>
            {busy ? "Uploading…" : "Upload"}
          </button>
        </form>
      )}

      {isOwner && report.status === "DRAFT" && (
        <button data-testid="submit-report" disabled={busy} onClick={() => action(`/api/reports/${report.id}/submit`)}>
          Submit for review
        </button>
      )}
      {isOwner && report.status === "REJECTED" && (
        <button onClick={() => action(`/api/reports/${report.id}/reopen`)}>Reopen and revise</button>
      )}

      {isOwner && (
        <>
          <h2>Expense assistant</h2>
          {report.approvals?.length > 0 && (
          <div className="pending-banner">
            <p>
              Pending request:{" "}
              {report.approvals[0].kind === "RUN_AUTOMATION"
                ? "submit this claim to the reimbursement portal"
                : "submit this report for review"}
              . Approve?
            </p>
              <button onClick={() => action(`/api/approvals/${report.approvals[0].id}`, { decision: "APPROVED" }).then(load)}>
                Approve submission
              </button>
              <button onClick={() => action(`/api/approvals/${report.approvals[0].id}`, { decision: "REJECTED" }).then(load)}>
                Reject
              </button>
            </div>
          )}
          <div data-testid="chat" className="chat-panel">
            {chat.map((m) =>
              m.role === "USER" ? (
                <div key={m.id} className="chat-msg user">
                  <div className="bubble">
                    <strong>You:</strong> {m.content}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="chat-msg assistant">
                  <div className="bubble chat-md">
                    <strong>Assistant:</strong>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                  </div>
                </div>
              ),
            )}
            {chat.length === 0 && <p className="muted">Ask the assistant to add expenses, check policy, or prepare the submission.</p>}
            <div ref={chatEndRef} />
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!chatInput.trim() || chatBusy) return;
              setChatBusy(true);
              setError("");
              try {
                const res = await fetch(`/api/reports/${report.id}/chat`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ message: chatInput }),
                });
                if (!res.ok) {
                  const data = await res.json().catch(() => null);
                  setError(data?.error ?? "Chat failed");
                } else {
                  // Keep the draft on failure; clear only on success.
                  setChatInput("");
                }
              } catch {
                setError("Network error — please try again");
              }
              setChatBusy(false);
              await load();
            }}
          >
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="e.g. Add a 12.50 lunch at Kebab Palace from 2026-12-01"
              style={{ width: "30rem" }}
            />
            <button type="submit" disabled={chatBusy}>
              {chatBusy ? "Thinking..." : "Send"}
            </button>
          </form>
        </>
      )}

      {me?.role === "MANAGER" && report.status === "SUBMITTED" && (
        <>
          <h2>Decision</h2>
          <textarea data-testid="manager-note" placeholder="Note (required to reject)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button data-testid="approve-report" disabled={busy} onClick={() => action(`/api/reports/${report.id}/decision`, { decision: "APPROVED", note }).then((ok) => {
            if (ok) setNote("");
          })}>
            Approve
          </button>
          <button data-testid="reject-report" disabled={busy} onClick={() => action(`/api/reports/${report.id}/decision`, { decision: "REJECTED", note }).then((ok) => {
            if (ok) setNote("");
          })}>
            Reject
          </button>
        </>
      )}

      {report.automationRuns?.length > 0 && (
        <>
          <h2>Portal submissions</h2>
          <ul>
            {report.automationRuns.map((r) => (
              <li key={r.id}>
                {r.status} {r.screenshotPath && <a href={`/api/screenshots/${r.id}`}>(screenshot)</a>}
                <pre style={{ whiteSpace: "pre-wrap" }}>{r.log}</pre>
              </li>
            ))}
          </ul>
        </>
      )}

      {error && <p role="alert" data-testid="form-error">{error}</p>}
    </main>
  );
}
