/**
 * FusionAI Genie — iOS push-to-talk fallback + per-IP rate limiting
 * (Dec 19, 2026 slice). Runs against a local production build like
 * the rest of the suite; no real keys, no real mic.
 *
 * iOS is simulated by overriding the UA/platform/touch points and
 * stubbing SpeechRecognition + getUserMedia + speechSynthesis, so
 * the suite can prove the gesture-only start, mic priming order,
 * one-tap-one-utterance accumulation, plain errors, the watchdog,
 * and that desktop continuous recognition is unchanged. Real
 * iPhone mic behaviour remains a [phone test] — never claimed here.
 */
import { test, expect, type Page } from "@playwright/test";
import { isIOSLike, recognitionErrorMessage } from "../lib/genie-voice";
import { checkRateLimit, GENIE_RATE_LIMITS } from "../lib/rate-limit";

/* Unique IP per call in this file's own 10.71.<run>.<n> range.
 * The old small-range random draws (one octet, 200-250 values)
 * collided with other spec files' fixed/sequential IPs and with
 * burst state left in the reused server/worker limiter store by
 * earlier tests or back-to-back runs (suite flake). A per-run
 * random octet + per-test counter makes every burst IP fresh. */
const runOctet = globalThis.crypto.getRandomValues(new Uint8Array(1))[0];
let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `10.71.${runOctet}.${ipCounter}`;
}

/* ---------------- pure helpers ---------------- */

test("isIOSLike: iPhone/iPad/iPod and iPadOS desktop UA; not desktop", () => {
  expect(
    isIOSLike("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone", 5),
  ).toBe(true);
  expect(isIOSLike("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", "iPad", 5)).toBe(true);
  // iPadOS Safari desktop UA: Macintosh + MacIntel + touch points.
  expect(
    isIOSLike("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5),
  ).toBe(true);
  expect(
    isIOSLike("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0),
  ).toBe(false);
  expect(isIOSLike("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32", 0)).toBe(false);
});

test("recognition errors are plain; a timer-restart refusal is never a blocked mic", () => {
  const timerRefusal = recognitionErrorMessage("not-allowed", {
    fromTimerRestart: true,
    pushToTalk: true,
  });
  expect(timerRefusal).not.toContain("Microphone blocked");
  expect(timerRefusal).toContain("tap to talk");
  // Refused from the tap itself: genuinely blocked, with guidance.
  expect(recognitionErrorMessage("not-allowed", { pushToTalk: true })).toContain(
    "Microphone blocked",
  );
  expect(recognitionErrorMessage("network", { pushToTalk: true })).toContain("Wi-Fi");
  expect(recognitionErrorMessage("no-speech", { pushToTalk: true })).toContain(
    "didn't hear anything",
  );
});

test("rate limiter: sliding window per IP, refused requests do not extend the wait", () => {
  const ip = uniqueIp();
  const req = () =>
    new Request("http://localhost/api/genie-ask", {
      headers: { "x-forwarded-for": ip },
    });
  const rule = { limit: 3, windowMs: 60_000 };
  const t0 = Date.now();
  expect(checkRateLimit(req(), "test-bucket", rule, t0).allowed).toBe(true);
  expect(checkRateLimit(req(), "test-bucket", rule, t0 + 1).allowed).toBe(true);
  expect(checkRateLimit(req(), "test-bucket", rule, t0 + 2).allowed).toBe(true);
  const refused = checkRateLimit(req(), "test-bucket", rule, t0 + 3);
  expect(refused.allowed).toBe(false);
  expect(refused.retryAfterSeconds).toBeGreaterThan(0);
  // A different IP is unaffected.
  const other = new Request("http://localhost/api/genie-ask", {
    headers: { "x-forwarded-for": uniqueIp() },
  });
  expect(checkRateLimit(other, "test-bucket", rule, t0 + 3).allowed).toBe(true);
  // After the window slides past, the first IP is allowed again.
  expect(checkRateLimit(req(), "test-bucket", rule, t0 + 60_001).allowed).toBe(true);
  // Shipped limits stay demo-friendly: a Talk session is far below them.
  expect(GENIE_RATE_LIMITS["genie-live-token"].limit).toBeGreaterThanOrEqual(10);
  expect(GENIE_RATE_LIMITS["genie-ask"].limit).toBeGreaterThanOrEqual(10);
});

/* ---------------- browser stubs ---------------- */

interface StubOptions {
  ios: boolean;
  watchdogMs?: number;
}

async function stubBrowserVoice(page: Page, opts: StubOptions) {
  await page.route("**/api/genie-live-token", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { configured: false } });
    } else {
      await route.fulfill({ status: 503, json: { error: "not_configured" } });
    }
  });
  await page.addInitScript(
    ({ ios, watchdogMs }: StubOptions) => {
      const w = window as unknown as Record<string, unknown>;
      w.__ORDER__ = [] as string[];
      w.__RECS__ = [] as unknown[];
      if (watchdogMs) w.__GENIE_PTT_WATCHDOG_MS__ = watchdogMs;
      if (ios) {
        Object.defineProperty(navigator, "userAgent", {
          value:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
          configurable: true,
        });
        Object.defineProperty(navigator, "platform", {
          value: "iPhone",
          configurable: true,
        });
        Object.defineProperty(navigator, "maxTouchPoints", {
          value: 5,
          configurable: true,
        });
      }
      class FakeRecognition {
        lang = "";
        interimResults = false;
        continuous = false;
        maxAlternatives = 1;
        onresult: ((e: unknown) => void) | null = null;
        onerror: ((e: { error: string }) => void) | null = null;
        onend: (() => void) | null = null;
        startCount = 0;
        stopCount = 0;
        abortCount = 0;
        constructor() {
          (w.__RECS__ as unknown[]).push(this);
        }
        start() {
          this.startCount++;
          (w.__ORDER__ as string[]).push("rec-start");
        }
        stop() {
          this.stopCount++;
          (w.__ORDER__ as string[]).push("rec-stop");
        }
        abort() {
          this.abortCount++;
          (w.__ORDER__ as string[]).push("rec-abort");
        }
      }
      w.SpeechRecognition = FakeRecognition;
      w.webkitSpeechRecognition = FakeRecognition;
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          getUserMedia: async () => {
            (w.__ORDER__ as string[]).push("prime");
            return {
              getTracks: () => [
                {
                  stop: () => (w.__ORDER__ as string[]).push("prime-stop"),
                },
              ],
            };
          },
        },
        configurable: true,
      });
      // Plain-object voice would throw when assigned to a real
      // SpeechSynthesisUtterance, so stub the utterance class too.
      w.SpeechSynthesisUtterance = class {
        text: string;
        lang = "";
        voice: unknown = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      };
      Object.defineProperty(window, "speechSynthesis", {
        value: {
          getVoices: () => [
            {
              lang: "en-US",
              name: "Test Voice",
              default: true,
              localService: true,
              voiceURI: "test",
            },
          ],
          speak: (u: { text: string; onend: (() => void) | null }) => {
            (w.__ORDER__ as string[]).push("speak");
            window.setTimeout(() => u.onend?.(), 10);
          },
          cancel: () => undefined,
        },
        configurable: true,
      });
    },
    opts,
  );
}

async function openAndStartTalk(page: Page) {
  await page.goto("/app");
  await page.getByTestId("genie-button").click();
  await expect(page.getByTestId("genie-panel")).toBeVisible();
  await page.getByTestId("genie-talk-start").click();
  await expect(page.getByTestId("genie-voice-path")).toContainText("Browser voice");
}

interface RecState {
  instances: number;
  continuous: boolean;
  startCount: number;
  abortCount: number;
  order: string[];
}

async function recState(page: Page): Promise<RecState> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __RECS__: Array<{
        continuous: boolean;
        startCount: number;
        abortCount: number;
      }>;
      __ORDER__: string[];
    };
    const rec = w.__RECS__[w.__RECS__.length - 1];
    return {
      instances: w.__RECS__.length,
      continuous: rec?.continuous ?? false,
      startCount: rec?.startCount ?? 0,
      abortCount: rec?.abortCount ?? 0,
      order: [...w.__ORDER__],
    };
  });
}

async function fireResult(page: Page, transcript: string, isFinal: boolean) {
  await page.evaluate(
    ({ transcript, isFinal }) => {
      const w = window as unknown as {
        __RECS__: Array<{ onresult: ((e: unknown) => void) | null }>;
      };
      const rec = w.__RECS__[w.__RECS__.length - 1];
      rec.onresult?.({
        resultIndex: 0,
        results: [{ isFinal, length: 1, 0: { transcript } }],
      });
    },
    { transcript, isFinal },
  );
}

async function fireEnd(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      __RECS__: Array<{ onend: (() => void) | null }>;
    };
    w.__RECS__[w.__RECS__.length - 1].onend?.();
  });
}

async function fireError(page: Page, error: string) {
  await page.evaluate((error) => {
    const w = window as unknown as {
      __RECS__: Array<{ onerror: ((e: { error: string }) => void) | null }>;
    };
    w.__RECS__[w.__RECS__.length - 1].onerror?.({ error });
  }, error);
}

/* ---------------- iOS push-to-talk ---------------- */

test("iOS: push-to-talk — no auto-start, prime before start, one tap one utterance, turns accumulate", async ({
  page,
}) => {
  await stubBrowserVoice(page, { ios: true });
  await openAndStartTalk(page);

  // Nothing auto-starts on iOS: recognition waits for the tap.
  const ptt = page.getByTestId("genie-ptt");
  await expect(ptt).toBeVisible();
  await expect(ptt).toHaveText("Tap to talk");
  let state = await recState(page);
  expect(state.continuous).toBe(false);
  expect(state.startCount).toBe(0);
  await expect(page.getByTestId("genie-talk-note")).toContainText("one tap, one question");

  // Tap: mic is primed with getUserMedia BEFORE recognition starts.
  await ptt.click();
  await expect(ptt).toContainText("Listening");
  state = await recState(page);
  expect(state.startCount).toBe(1);
  expect(state.order.indexOf("prime")).toBeGreaterThanOrEqual(0);
  expect(state.order.indexOf("prime")).toBeLessThan(state.order.indexOf("rec-start"));

  // Live interim text is shown as "Heard: …".
  await fireResult(page, "how do I use", false);
  await expect(page.getByTestId("genie-talk-messages")).toContainText(
    "Heard: how do I use",
  );

  // Final + end finishes the utterance; Genie answers; recognition
  // does NOT auto-restart — the button waits for the next tap.
  await fireResult(page, "how do I use chat", true);
  await fireEnd(page);
  await expect(page.getByTestId("genie-talk-messages")).toContainText("how do I use chat");
  await expect(ptt).toHaveText("Tap to talk", { timeout: 10_000 });
  state = await recState(page);
  expect(state.startCount).toBe(1);

  // Second tap, second utterance: turns accumulate in the transcript.
  await ptt.click();
  await expect(ptt).toContainText("Listening");
  await fireResult(page, "what is the upload limit", true);
  await fireEnd(page);
  await expect(page.getByTestId("genie-talk-messages")).toContainText(
    "what is the upload limit",
  );
  await expect(page.getByTestId("genie-talk-messages")).toContainText("how do I use chat");
  await expect(ptt).toHaveText("Tap to talk", { timeout: 10_000 });
  state = await recState(page);
  expect(state.startCount).toBe(2);
});

test("iOS: plain errors — network names Wi-Fi; non-gesture refusal is never a blocked mic", async ({
  page,
}) => {
  await stubBrowserVoice(page, { ios: true });
  await openAndStartTalk(page);
  const ptt = page.getByTestId("genie-ptt");
  await ptt.click();
  await expect(ptt).toContainText("Listening");

  await fireError(page, "network");
  await expect(page.getByTestId("genie-talk-note")).toContainText("check Wi-Fi");
  await expect(ptt).toHaveText("Tap to talk");

  // A not-allowed arriving with no gesture start behind it (the
  // timer-restart refusal shape) must not be reported as blocked.
  await fireError(page, "not-allowed");
  const note = page.getByTestId("genie-talk-note");
  await expect(note).toContainText("Listening paused");
  await expect(note).not.toContainText("Microphone blocked");
  await expect(page.getByTestId("genie-talk-end")).toBeVisible();
  await expect(ptt).toHaveText("Tap to talk");
});

test("iOS: mic refused from the tap itself is reported blocked, with guidance", async ({
  page,
}) => {
  await stubBrowserVoice(page, { ios: true });
  await openAndStartTalk(page);
  await page.getByTestId("genie-ptt").click();
  await expect(page.getByTestId("genie-ptt")).toContainText("Listening");
  await fireError(page, "not-allowed");
  await expect(page.getByTestId("genie-talk-note")).toContainText("Microphone blocked");
  await expect(page.getByTestId("genie-talk-note")).toContainText("site settings");
  await expect(page.getByTestId("genie-talk-start")).toBeVisible();
});

test("iOS: watchdog recovers the silent hang to a tappable state", async ({ page }) => {
  await stubBrowserVoice(page, { ios: true, watchdogMs: 300 });
  await openAndStartTalk(page);
  const ptt = page.getByTestId("genie-ptt");
  await ptt.click();
  await expect(ptt).toContainText("Listening");
  // No result, no end, no error: the watchdog fires.
  await expect(page.getByTestId("genie-talk-note")).toContainText(
    "Listening didn't start — tap to talk again.",
    { timeout: 5_000 },
  );
  await expect(ptt).toHaveText("Tap to talk");
  const state = await recState(page);
  expect(state.abortCount).toBeGreaterThanOrEqual(1);
});

test("desktop: continuous recognition unchanged — auto-start, no tap button, auto-restart after reply", async ({
  page,
}) => {
  await stubBrowserVoice(page, { ios: false });
  await openAndStartTalk(page);
  await expect(page.getByTestId("genie-ptt")).toHaveCount(0);
  let state = await recState(page);
  expect(state.continuous).toBe(true);
  expect(state.startCount).toBe(1);
  expect(state.order).not.toContain("prime");

  await fireResult(page, "how do I use chat", true);
  await expect(page.getByTestId("genie-talk-messages")).toContainText(
    "how do I use chat",
    { timeout: 10_000 },
  );
  // After Genie speaks, desktop recognition restarts by itself.
  await expect
    .poll(async () => (await recState(page)).startCount, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(2);
  state = await recState(page);
  expect(state.order).toContain("speak");
});

/* ---------------- rate limiting (integration) ---------------- */

test("rate limit: genie-live-token bursts get an honest 429 with Retry-After", async ({
  request,
}) => {
  const ip = uniqueIp();
  const { limit } = GENIE_RATE_LIMITS["genie-live-token"];
  for (let i = 0; i < limit; i++) {
    const res = await request.post("/api/genie-live-token", {
      headers: { "x-forwarded-for": ip },
      data: { model: "gemini-4-live" },
    });
    expect(res.status()).not.toBe(429);
  }
  const refused = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": ip },
    data: { model: "gemini-4-live" },
  });
  expect(refused.status()).toBe(429);
  const body = await refused.json();
  expect(body.error).toBe("rate_limited");
  expect(body.retryAfterSeconds).toBeGreaterThan(0);
  expect(Number(refused.headers()["retry-after"])).toBeGreaterThan(0);
  // Another IP is unaffected — no auth wall, demo stays open.
  const other = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": uniqueIp() },
    data: { model: "gemini-4-live" },
  });
  expect(other.status()).not.toBe(429);
});

test("rate limit: genie-ask bursts get an honest 429 before any model call", async ({
  request,
}) => {
  const ip = uniqueIp();
  const { limit } = GENIE_RATE_LIMITS["genie-ask"];
  for (let i = 0; i < limit; i++) {
    // Pre-filtered question: 200 with no model call, still counted.
    const res = await request.post("/api/genie-ask", {
      headers: { "x-forwarded-for": ip },
      data: { question: "what's the weather in Toronto" },
    });
    expect(res.status()).toBe(200);
  }
  const refused = await request.post("/api/genie-ask", {
    headers: { "x-forwarded-for": ip },
    data: { question: "what's the weather in Toronto" },
  });
  expect(refused.status()).toBe(429);
  expect((await refused.json()).error).toBe("rate_limited");
  expect(Number(refused.headers()["retry-after"])).toBeGreaterThan(0);
});

test("rate limit: genie-tts bursts get an honest 429", async ({ request }) => {
  const ip = uniqueIp();
  const { limit } = GENIE_RATE_LIMITS["genie-tts"];
  for (let i = 0; i < limit; i++) {
    const res = await request.post("/api/genie-tts", {
      headers: { "x-forwarded-for": ip },
      data: {},
    });
    expect(res.status()).not.toBe(429);
  }
  const refused = await request.post("/api/genie-tts", {
    headers: { "x-forwarded-for": ip },
    data: {},
  });
  expect(refused.status()).toBe(429);
  expect((await refused.json()).error).toBe("rate_limited");
});

test("token route: only allowlisted Live models may be minted (gemini-4 primary, 3.8 fallback)", async ({
  request,
}) => {
  const evil = await request.post("/api/genie-live-token", {
    headers: { "x-forwarded-for": uniqueIp() },
    data: { model: "some-paid-model" },
  });
  expect(evil.status()).toBe(400);
  expect((await evil.json()).error).toBe("model_not_allowed");
  // Allowlisted models pass validation (503 here: no key locally).
  for (const model of ["gemini-4-live", "gemini-3.8-live"]) {
    const res = await request.post("/api/genie-live-token", {
      headers: { "x-forwarded-for": uniqueIp() },
      data: { model },
    });
    expect(res.status()).toBe(503);
    expect((await res.json()).error).toBe("not_configured");
  }
});

/* Chat/Docs routes (Dec 19 follow-on): same limiter, plain-sentence
 * 429 because those clients surface `error` verbatim. Invalid bodies
 * are counted but never reach a provider, so no quota is spent. */
for (const route of ["chat", "edit", "convert", "parse-pdf"] as const) {
  test(`rate limit: /api/${route} bursts get an honest 429 with Retry-After`, async ({
    request,
  }) => {
    const ip = uniqueIp();
    const { limit } = GENIE_RATE_LIMITS[route];
    for (let i = 0; i < limit; i++) {
      const res = await request.post(`/api/${route}`, {
        headers: { "x-forwarded-for": ip },
        data: {},
      });
      expect(res.status()).not.toBe(429);
    }
    const refused = await request.post(`/api/${route}`, {
      headers: { "x-forwarded-for": ip },
      data: {},
    });
    expect(refused.status()).toBe(429);
    const body = await refused.json();
    expect(body.reason).toBe("rate_limited");
    expect(body.error).toContain("Too many requests");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(refused.headers()["retry-after"])).toBeGreaterThan(0);
    const other = await request.post(`/api/${route}`, {
      headers: { "x-forwarded-for": uniqueIp() },
      data: {},
    });
    expect(other.status()).not.toBe(429);
  });
}
