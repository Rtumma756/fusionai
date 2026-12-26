"use client";

import { useEffect, useState } from "react";

/**
 * Access-code unlock notice (Dec 23, 2026 slice).
 *
 * Renders NOTHING unless the server reports the gate is required
 * and this browser is not unlocked (or misconfigured, shown as
 * paused) — with the gate off (the free
 * no-account demo default) the page is byte-for-byte the same
 * experience as before. This is a shared access code, not an
 * account sign-in, and the copy says so.
 *
 * Pattern: design-templates P2 (login) reduced to one field + one
 * heavy CTA, inline error beside the field, 44px targets, 390px fit.
 */
type GateState =
  | { kind: "hidden" }
  | { kind: "locked"; configured: boolean; personal: boolean };

export default function AccessGate() {
  const [state, setState] = useState<GateState>({ kind: "hidden" });
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const quotaEnforced = data.quotaMode === "enforce";
        if (
          (data.mode === "required" && !data.authenticated) ||
          data.mode === "misconfigured" ||
          // Quotas enforced but this browser only holds a shared
          // session (no user label): spend routes refuse 403, so
          // invite a personal-code unlock instead of hiding.
          (quotaEnforced && data.authenticated && !data.userId) ||
          data.quotaMode === "misconfigured"
        ) {
          // Misconfigured (incl. an unrecognised mode value) shows
          // the paused notice instead of hiding while routes 503.
          setState({
            kind: "locked",
            configured:
              data.configured !== false &&
              data.quotaMode !== "misconfigured" &&
              data.quotaConfigured !== false,
            personal: quotaEnforced,
          });
        }
      })
      .catch(() => {
        // Status unreachable: render nothing rather than block the
        // demo on a notice; spend routes still enforce server-side.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.kind === "hidden") return null;

  async function unlock() {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.authenticated) {
        setCode("");
        setState({ kind: "hidden" });
        return;
      }
      setError(
        typeof data?.error === "string"
          ? data.error
          : "That access code was not accepted. Check it and try again.",
      );
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="access-gate" aria-label="Unlock FusionAI">
      <div className="access-gate-card">
        <p className="access-gate-eyebrow">Beta · Access code</p>
        <h2 className="access-gate-title">Enter your access code</h2>
        <p className="access-gate-note">
          {state.personal
            ? "This FusionAI deployment uses personal access codes with a daily allowance per person (not an account — no sign-up). Unlock with your personal code; this browser stays unlocked for 12 hours."
            : "This FusionAI deployment is protected by a shared access code (not an account — no sign-up, nothing stored about you). Unlock once and this browser stays unlocked for 12 hours."}
        </p>
        {state.configured ? (
          <form
            className="access-gate-form"
            onSubmit={(e) => {
              e.preventDefault();
              void unlock();
            }}
          >
            <label className="access-gate-label" htmlFor="access-code">
              Access code
            </label>
            <input
              id="access-code"
              className="access-gate-input"
              type="password"
              autoComplete="current-password"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "access-code-error" : undefined}
              disabled={busy}
            />
            {error && (
              <p id="access-code-error" className="access-gate-error" role="alert">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="access-gate-button"
              disabled={busy || !code.trim()}
            >
              {busy ? "Unlocking…" : "Unlock"}
            </button>
          </form>
        ) : (
          <p className="access-gate-error" role="alert">
            Access protection is switched on but not fully configured, so
            unlocking is paused. Please try again later.
          </p>
        )}
      </div>
    </section>
  );
}
