/**
 * Request guards for FusionAI's API routes (Dec 20, 2026 slice).
 *
 * The Dec 19 per-IP limiter bounds request *rate*, but three holes
 * remained, all spendable against the free-tier keys with no account:
 *
 * 1. Unbounded bodies. Every route parsed `req.json()` / `formData()`
 *    before any size check, and field caps (prompt 4,000 chars,
 *    section 16,000, …) only applied *after* the whole body was in
 *    memory. Worse, /api/chat capped only the last user message: the
 *    recent-history window sent to the model had no total-size cap,
 *    so one request could carry megabytes of "history" straight into
 *    provider token burn.
 * 2. Cross-site browser abuse. With no Origin check, any website a
 *    visitor had open could fire no-cors POSTs at these routes from
 *    the visitor's browser/IP and burn quota (the response is
 *    unreadable cross-origin, but the spend still happens).
 * 3. No security headers on pages (clickjacking, MIME sniffing,
 *    referrer leakage) — see next.config.ts.
 *
 * Honest limits: this is still not auth and not a global cap. A
 * non-browser client (curl) can omit Origin and is bounded only by
 * the per-instance per-IP limiter (lib/rate-limit.ts). A paid tier
 * or linked card still needs auth + a shared/distributed limiter
 * first — design in docs/auth-and-shared-limiter-design.md.
 */

import { NextResponse } from "next/server";

/** Per-route JSON body caps, sized from each route's field caps with
 * generous headroom for JSON overhead and multi-byte text. */
export const BODY_LIMITS = {
  // 20 history messages; total history text is separately trimmed
  // to MAX_HISTORY_CHARS before any model call.
  chat: 256_000,
  // 16,000-char section + 2,000-char instruction, worst-case UTF-8.
  edit: 128_000,
  // 1,000-char question + 4,000-char doc excerpt.
  "genie-ask": 64_000,
  // 3,000-char speakable text.
  "genie-tts": 32_000,
  // Just { model }.
  "genie-live-token": 4_096,
  // Just { code }.
  auth: 1_024,
} as const;

/** Multipart routes accept a ≤4 MB file; cap the whole declared body
 * just under Vercel's 4.5 MB function-body ceiling. */
export const MULTIPART_BODY_LIMIT = 4_500_000;

/** Total history text (chars) /api/chat will send to a model. Older
 * turns are dropped to fit; the newest message is always kept. */
export const MAX_HISTORY_CHARS = 32_000;

export type GuardFailure = {
  ok: false;
  status: 403 | 413;
  /** Machine code, e.g. "cross_origin" / "payload_too_large". */
  reason: string;
  /** Plain sentence for clients that surface `error` verbatim. */
  message: string;
};

/**
 * Same-origin check for browser requests. Browsers always send
 * Origin on POST; if it is present it must name this host. Requests
 * with no Origin (curl, health checks, tests) pass — they are
 * bounded by the rate limiter, and pretending otherwise would be a
 * false claim. Sec-Fetch-Site is honoured as a second signal when
 * a browser sends it without Origin.
 */
export function checkSameOrigin(req: Request): GuardFailure | null {
  const origin = req.headers.get("origin");
  if (origin) {
    // Host only: x-forwarded-host is client-spoofable wherever the
    // platform does not overwrite it, which would let a cross-site
    // caller simply name its own origin as the host.
    const host = req.headers.get("host") ?? "";
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
    if (!originHost || originHost !== host) {
      return {
        ok: false,
        status: 403,
        reason: "cross_origin",
        message: "This endpoint only accepts requests from the FusionAI app itself.",
      };
    }
    return null;
  }
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return {
      ok: false,
      status: 403,
      reason: "cross_origin",
      message: "This endpoint only accepts requests from the FusionAI app itself.",
    };
  }
  return null;
}

/** Declared-size check, run before the body is parsed. A missing or
 * bogus Content-Length passes here; readJsonBody still enforces the
 * cap while streaming, and the multipart routes re-check file size. */
export function checkDeclaredSize(
  req: Request,
  maxBytes: number,
): GuardFailure | null {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      status: 413,
      reason: "payload_too_large",
      message: `Request is too large (max ${Math.round(maxBytes / 1000)} KB).`,
    };
  }
  return null;
}

/** Origin + declared-size guard for the multipart routes. */
export function guardMultipartRequest(req: Request): GuardFailure | null {
  return checkSameOrigin(req) ?? checkDeclaredSize(req, MULTIPART_BODY_LIMIT);
}

export type JsonBodyResult<T> =
  | { ok: true; body: T }
  | GuardFailure
  | { ok: false; status: 400; reason: "invalid_json"; message: string };

/**
 * Read and parse a JSON body with a hard byte cap enforced *while*
 * reading, so an oversized or chunked body is refused before it is
 * fully buffered or parsed — never after.
 */
export async function readJsonBody<T>(
  req: Request,
  maxBytes: number,
): Promise<JsonBodyResult<T>> {
  const declared = checkDeclaredSize(req, maxBytes);
  if (declared) return declared;
  if (!req.body) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_json",
      message: "Request body must be valid JSON.",
    };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return {
        ok: false,
        status: 413,
        reason: "payload_too_large",
        message: `Request is too large (max ${Math.round(maxBytes / 1000)} KB).`,
      };
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(
    chunks.length === 1
      ? chunks[0]
      : chunks.reduce((acc, c) => {
          const next = new Uint8Array(acc.byteLength + c.byteLength);
          next.set(acc);
          next.set(c, acc.byteLength);
          return next;
        }, new Uint8Array(0)),
  );
  try {
    return { ok: true, body: JSON.parse(text) as T };
  } catch {
    return {
      ok: false,
      status: 400,
      reason: "invalid_json",
      message: "Request body must be valid JSON.",
    };
  }
}

/**
 * Guard response in each route family's existing shape: Genie
 * routes use machine codes, Chat/Docs clients surface `error`
 * verbatim so they get the plain sentence.
 */
export function guardResponse(
  failure: GuardFailure | { status: number; reason: string; message: string },
  style: "code" | "sentence",
): NextResponse {
  return new NextResponse(
    JSON.stringify(
      style === "code"
        ? { error: failure.reason, reason: failure.reason }
        : { error: failure.message, reason: failure.reason },
    ),
    { status: failure.status, headers: { "Content-Type": "application/json" } },
  );
}

interface TextPart {
  type?: string;
  text?: string;
}
interface HistoryMessage {
  role?: string;
  parts?: TextPart[];
  content?: unknown;
}

function messageTextChars(message: HistoryMessage): number {
  if (!message || typeof message !== "object") return 0;
  if (Array.isArray(message.parts)) {
    return message.parts.reduce(
      (sum, p) =>
        sum + (p && p.type === "text" && typeof p.text === "string" ? p.text.length : 0),
      0,
    );
  }
  return typeof message.content === "string" ? message.content.length : 0;
}

/**
 * Trim a chat history window to a total text budget by dropping the
 * oldest turns. The newest message is always kept (its own length
 * is capped separately), so a long legitimate conversation keeps
 * working instead of erroring — it just sends less history.
 */
export function trimHistoryToCharBudget<T extends HistoryMessage>(
  messages: T[],
  budget: number = MAX_HISTORY_CHARS,
): T[] {
  let total = messages.reduce((sum, m) => sum + messageTextChars(m), 0);
  let start = 0;
  while (total > budget && start < messages.length - 1) {
    total -= messageTextChars(messages[start]);
    start += 1;
  }
  return messages.slice(start);
}
