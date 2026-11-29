/**
 * Client-side monthly counter for the Adobe PDF Services fallback.
 *
 * The free Adobe tier is 500 Document Transactions/month. This per-browser
 * counter is the practical guard: before calling /api/parse-pdf the client
 * checks it and refuses once the current month hits 500. The server also
 * keeps its own counter (see lib/adobe.ts). Neither counter is a global
 * account-level meter — Adobe enforces the account limit itself — but
 * together they stop runaway use from this app.
 */

const KEY = "fusionai:adobe-uses:v1";
export const ADOBE_MONTHLY_CAP = 500;

interface AdobeUsage {
  month: string; // "2026-11"
  count: number;
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function getAdobeUsage(): AdobeUsage {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { month: currentMonth(), count: 0 };
    const parsed = JSON.parse(raw) as AdobeUsage;
    if (parsed.month !== currentMonth()) {
      return { month: currentMonth(), count: 0 };
    }
    return { month: parsed.month, count: Math.max(0, parsed.count || 0) };
  } catch {
    return { month: currentMonth(), count: 0 };
  }
}

export function recordAdobeUse(): void {
  try {
    const usage = getAdobeUsage();
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ month: usage.month, count: usage.count + 1 }),
    );
  } catch {
    // localStorage unavailable — the server-side cap still applies.
  }
}
