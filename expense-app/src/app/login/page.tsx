"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    let res: Response;
    try {
      res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    } catch {
      setError("Network error — check your connection and try again");
      return;
    }
    if (res.ok) {
      router.push("/");
      router.refresh();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error ?? "Login failed");
    }
  }

  return (
    <main>
      <div className="login-card">
        <h1>Sign in</h1>
        <form onSubmit={submit}>
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@demo.dev"
            required
          />
          <button type="submit">Sign in</button>
        </form>
        {error && <p role="alert">{error}</p>}
        <p className="hint">Demo users: alex@demo.dev, pat@demo.dev, sam@demo.dev</p>
      </div>
    </main>
  );
}
