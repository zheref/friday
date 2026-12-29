"use client";

import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/client";

/** Only same-app relative paths are valid return targets (no open redirects). */
function safeNext(raw: string | null) {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || raw.startsWith("/unlock")) return "/";
  return raw;
}

/** Read at call time (client only), so the page itself prerenders without a Suspense bailout. */
const nextTarget = () => safeNext(new URLSearchParams(window.location.search).get("next"));

export function UnlockForm() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Already unlocked (or no gate)? Go straight back.
    api
      .session()
      .then((s) => {
        if (s.authenticated) window.location.replace(nextTarget());
      })
      .catch(() => {});
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.login(token.trim());
      window.location.replace(nextTarget());
    } catch (err) {
      setError((err as Error).message);
      setToken("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-line bg-surface/80 p-8 shadow-2xl backdrop-blur">
      <div className="mx-auto mb-6 grid size-12 place-items-center rounded-full border-2 border-cyan/70 shadow-[0_0_28px_rgb(34_211_238/0.35)]">
        <div className="size-2.5 rounded-full bg-amber" />
      </div>
      <p className="text-center text-[12px] font-semibold tracking-[0.32em] text-ink">F.R.I.D.A.Y.</p>
      <h1 className="mt-2 text-center text-lg font-semibold tracking-tight">Unlock this workspace</h1>
      <p className="mt-1.5 text-center text-sm text-muted">This Friday is served on your network. Enter its access token to continue.</p>

      <label className="mt-6 block space-y-1.5">
        <span className="label">Access token</span>
        <input
          ref={input}
          autoFocus
          type="password"
          autoComplete="current-password"
          spellCheck={false}
          className="field font-mono"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? "unlock-error" : undefined}
        />
      </label>
      {error && (
        <p id="unlock-error" role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      <button type="submit" className="btn-accent mt-5 w-full justify-center py-2" disabled={busy || !token.trim()}>
        {busy ? "Unlocking…" : "Unlock"}
      </button>
      <p className="mt-4 text-center text-[11px] text-muted">The token is set by whoever runs this server (FRIDAY_ACCESS_TOKEN).</p>
    </form>
  );
}
