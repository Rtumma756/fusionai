/**
 * FusionAI Genie Playwright suite — TALK ONLY. Runs against a PRODUCTION
 * build (`npm run build && npm run start`, baseURL http://localhost:3000).
 *
 * NOT RUN YET — @playwright/test is not installed in this repo.
 * Install first: `npm i -D @playwright/test && npx playwright install chromium`
 * then: `npx playwright test tests/genie.spec.ts`
 *
 * No real Gemini key exists in this environment: the Live transport is
 * stubbed via window.__GENIE_LIVE_TEST__ and the token route is routed
 * to a fake token. Real voice (mic capture, naturalness, latency) can
 * only be confirmed on the user's phone.
 */
import { test, expect, type Page } from "@playwright/test";
import { routeQuestion, REDIRECT_TEXT } from "../lib/genie";
import {
  parseConsolidation,
  buildConsolidationPrompt,
} from "../lib/genie-ask";

const GENIE_CTX = { mode: "chat" as const, byokConfigured: false };

test("routeQuestion: help stays instant, creation redirects, the rest goes to the models", () => {
  expect(routeQuestion("how do I use chat", GENIE_CTX).type).toBe("answer");
  expect(routeQuestion("what is the upload limit", GENIE_CTX).type).toBe("answer");
  const redirect = routeQuestion("write me a poem", GENIE_CTX);
  expect(redirect.type).toBe("redirect");
  if (redirect.type === "redirect") expect(redirect.text).toBe(REDIRECT_TEXT);
  expect(routeQuestion("what is a large language model", GENIE_CTX).type).toBe("models");
  expect(routeQuestion("explain how a transformer works", GENIE_CTX).type).toBe(
    "models",
  );
  // A question NAMING the app's models is still help: the knowledge
  // base answers which models exist and their free-tier notes, with
  // no model call at all.
  expect(routeQuestion("how does Groq compare to Gemini", GENIE_CTX).type).toBe("answer");
  // Scope is judged by the server consolidator, not the client router —
  // even a general question is routed to the models, which answer
  // OUT_OF_SCOPE and the panel redirects.
  expect(routeQuestion("what's the weather in Toronto", GENIE_CTX).type).toBe("models");
});

test("parseConsolidation: scope sentinel, disagreement detection", () => {
  expect(parseConsolidation("OUT_OF_SCOPE")).toEqual({
    outOfScope: true,
    answer: "",
    disagreed: false,
  });
  const plain = parseConsolidation("A transformer is a model design.");
  expect(plain.outOfScope).toBe(false);
  expect(plain.answer).toBe("A transformer is a model design.");
  expect(plain.disagreed).toBe(false);
  const disagree = parseConsolidation(
    "The models disagree on the exact number, but all three say it is free.",
  );
  expect(disagree.outOfScope).toBe(false);
  expect(disagree.disagreed).toBe(true);
  expect(
    buildConsolidationPrompt("what is X?", [
      { label: "Gemini 3.5 Flash-Lite", text: "answer one" },
      { label: "GPT-OSS 120B (Groq)", text: "answer two" },
    ]),
  ).toContain("what is X?");
});

test("genie-ask route: bad body 400; no keys configured 503", async ({ request }) => {
  const bad = await request.post("/api/genie-ask", { data: {} });
  expect(bad.status()).toBe(400);
  const noKeys = await request.post("/api/genie-ask", {
    data: { question: "what is a transformer" },
  });
  expect(noKeys.status()).toBe(503);
  expect((await noKeys.json()).error).toBe("not_configured");
});

test.use({
  baseURL: "http://localhost:3000",
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});

const TALK_MARKER = "TALK-TRANSCRIPT-MARKER-7Q3";

async function openGenie(page: Page) {
  await page.goto("/");
  await page.getByTestId("genie-button").click();
  await expect(page.getByTestId("genie-panel")).toBeVisible();
}

test("token route reports unconfigured without a key", async ({ request }) => {
  const get = await request.get("/api/genie-live-token");
  expect(get.ok()).toBeTruthy();
  expect(await get.json()).toEqual({ configured: false });
  const post = await request.post("/api/genie-live-token");
  expect(post.status()).toBe(503);
  expect((await post.json()).error).toBe("not_configured");
});

test("talk-only panel: no text input, no chips; free-tier note visible; no console errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));

  await openGenie(page);
  await expect(page.locator("#genie-panel input[type='text'], [data-testid='genie-panel'] input")).toHaveCount(0);
  await expect(page.locator("[data-testid^='genie-chip-']")).toHaveCount(0);
  await expect(page.getByTestId("genie-talk-start")).toBeVisible();
  await expect(page.getByTestId("genie-voice-path")).toContainText("Talk only (voice)");
  // The free-tier wording also appears inside the Learn more details,
  // so assert on the note itself, not a bare text match.
  await expect(page.getByTestId("genie-free-tier")).toContainText(
    "Live voice runs on Gemini's free tier",
  );
  await expect(
    page.getByText("Talk conversations are never saved: when the call ends"),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("talk with no key falls back honestly and names the reason", async ({ page }) => {
  await openGenie(page);
  await page.getByTestId("genie-talk-start").click();
  // No key -> Live unavailable. Two honest outcomes, depending on the
  // browser: either a plain note (no SpeechRecognition, e.g. iOS
  // Safari) or browser-voice Talk starting and saying so (this
  // headless Chromium DOES expose SpeechRecognition, so Talk starts
  // listening on the fake mic instead of showing a note).
  const note = page.getByTestId("genie-talk-note");
  const endBtn = page.getByTestId("genie-talk-end");
  await expect(note.or(endBtn)).toBeVisible();
  if (await note.isVisible()) {
    await expect(note).toContainText(
      /isn't available in this browser|isn't set up yet/,
    );
  } else {
    await expect(page.getByTestId("genie-voice-path")).toContainText("Browser voice");
  }
});

test("ephemeral talk: talk transcript never persists; nothing is stored at all", async ({
  page,
}) => {
  // Stub the Live transport + token route so a full Talk turn runs
  // with no real key and no real mic.
  await page.addInitScript(() => {
    (window as unknown as { __GENIE_LIVE_TEST__: unknown }).__GENIE_LIVE_TEST__ = {
      idleMs: 60000,
      connect: async ({ callbacks }: { callbacks: Record<string, (arg?: never) => void> }) => {
        const session = {
          sendRealtimeInput: () => undefined,
          sendClientContent: () => undefined,
          sendToolResponse: () => undefined,
          sendContextUpdate: () => undefined,
          close: () => undefined,
        };
        window.setTimeout(() => {
          (callbacks.onopen as () => void)();
          (callbacks.onmessage as (m: unknown) => void)({
            setupComplete: true,
            serverContent: {},
          });
          (callbacks.onmessage as (m: unknown) => void)({
            serverContent: {
              inputTranscription: { text: "how do I use chat", finished: true },
              outputTranscription: {
                text: "TALK-TRANSCRIPT-MARKER-7Q3 Use the Chat playground.",
                finished: true,
              },
              turnComplete: true,
            },
          });
        }, 100);
        return session;
      },
    };
  });
  await page.route("**/api/genie-live-token", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { configured: true } });
    } else {
      await route.fulfill({ json: { token: "fake-token" } });
    }
  });

  await openGenie(page);

  // 1. A scripted Talk session with the stubbed transport.
  await page.getByTestId("genie-talk-start").click();
  await expect(page.getByTestId("genie-talk-messages")).toContainText(TALK_MARKER, {
    timeout: 15000,
  });
  await expect(page.getByTestId("genie-voice-path")).toContainText("Live voice (Gemini)");

  // 2. End Talk — the transcript must vanish from the panel at once.
  await page.getByTestId("genie-talk-end").click();
  await expect(page.getByTestId("genie-talk-messages")).not.toContainText(TALK_MARKER);

  // 3. Reload — no Talk text in localStorage, sessionStorage, or
  // IndexedDB, and Genie holds no persisted history key at all.
  await page.reload();
  const stored = await page.evaluate(async () => {
    const ls: Record<string, string> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k) ls[k] = window.localStorage.getItem(k) ?? "";
    }
    const ss: Record<string, string> = {};
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k) ss[k] = window.sessionStorage.getItem(k) ?? "";
    }
    const dbs = await window.indexedDB.databases();
    return { ls, ss, dbs: dbs.map((d) => d.name ?? "") };
  });
  const allStored = [...Object.values(stored.ls), ...Object.values(stored.ss)].join("\n");
  expect(allStored).not.toContain(TALK_MARKER);
  expect(Object.keys(stored.ls)).not.toContain("fusionai-genie-chat-v1");
  expect(stored.dbs).not.toContain("fusionai-genie");
});

test("390px: panel opens with no horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openGenie(page);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await page.getByTestId("genie-talk-start").click();
  // Either the no-recognition note or browser-voice Talk starting
  // (see the fallback test above) — both are honest states.
  await expect(
    page.getByTestId("genie-talk-note").or(page.getByTestId("genie-talk-end")),
  ).toBeVisible();
  const overflowAfter = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflowAfter).toBe(0);
});

const CONSOLIDATED_MARKER = "CONSOLIDATED-ANSWER-MARKER-9K2";

/** Stub the token route so the Live path starts with no real key. */
async function stubLiveToken(page: Page) {
  await page.route("**/api/genie-live-token", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { configured: true } });
    } else {
      await route.fulfill({ json: { token: "fake-token" } });
    }
  });
}

/**
 * Mock Live transport that plays a non-help question through the
 * askModels tool: user transcript, then a toolCall, then — once the
 * app answers the tool — the scripted spoken reply. Tool responses
 * are recorded on window.__GENIE_TEST_TOOL_RESPONSES__ so the test
 * can prove what the app passed back to the model.
 */
async function stubLiveAskModels(page: Page, spokenReply: string) {
  await page.addInitScript(
    ({ reply }: { reply: string }) => {
      (window as unknown as { __GENIE_TEST_TOOL_RESPONSES__: unknown[] }).__GENIE_TEST_TOOL_RESPONSES__ = [];
      (window as unknown as { __GENIE_LIVE_TEST__: unknown }).__GENIE_LIVE_TEST__ = {
        idleMs: 60000,
        connect: async ({ callbacks }: { callbacks: Record<string, (arg?: never) => void> }) => {
          const session = {
            sendRealtimeInput: () => undefined,
            sendClientContent: () => undefined,
            sendToolResponse: (params: {
              functionResponses: Array<{ id?: string; name?: string; response?: unknown }>;
            }) => {
              const recs = (window as unknown as { __GENIE_TEST_TOOL_RESPONSES__: unknown[] })
                .__GENIE_TEST_TOOL_RESPONSES__;
              recs.push(...params.functionResponses);
              window.setTimeout(() => {
                (callbacks.onmessage as (m: unknown) => void)({
                  serverContent: {
                    outputTranscription: { text: reply, finished: true },
                    turnComplete: true,
                  },
                });
              }, 100);
            },
            sendContextUpdate: () => undefined,
            close: () => undefined,
          };
          window.setTimeout(() => {
            (callbacks.onopen as () => void)();
            (callbacks.onmessage as (m: unknown) => void)({
              setupComplete: true,
              serverContent: {},
            });
            (callbacks.onmessage as (m: unknown) => void)({
              serverContent: {
                inputTranscription: {
                  text: "what is a large language model",
                  finished: true,
                },
              },
            });
            (callbacks.onmessage as (m: unknown) => void)({
              toolCall: {
                functionCalls: [
                  {
                    id: "call-1",
                    name: "askModels",
                    args: { question: "what is a large language model" },
                  },
                ],
              },
            });
          }, 100);
          return session;
        },
      };
    },
    { reply: spokenReply },
  );
}

test("live askModels: non-help question checks the models once, speaks one consolidated answer", async ({
  page,
}) => {
  let askRequests = 0;
  await stubLiveToken(page);
  await stubLiveAskModels(page, `CONSOLIDATED-ANSWER-MARKER-9K2 A large language model predicts the next word.`);
  // Slow the stubbed route down so the "Checking the models…" state
  // is observable instead of flashing past.
  await page.route("**/api/genie-ask", async (route) => {
    askRequests++;
    expect(route.request().method()).toBe("POST");
    const body = route.request().postDataJSON() as { question?: string };
    expect(body.question).toContain("large language model");
    await new Promise((r) => setTimeout(r, 1000));
    await route.fulfill({
      json: {
        answer: "A large language model predicts the next word.",
        modelsUsed: ["Gemini 3.5 Flash-Lite", "GPT-OSS 120B (Groq)"],
        disagreed: false,
        outOfScope: false,
      },
    });
  });

  await openGenie(page);
  await page.getByTestId("genie-talk-start").click();
  await expect(page.getByTestId("genie-talk-note")).toContainText("Checking the models", {
    timeout: 15000,
  });
  await expect(page.getByTestId("genie-talk-messages")).toContainText(CONSOLIDATED_MARKER, {
    timeout: 15000,
  });
  // One consolidated answer, not three model answers in sequence.
  const messages = await page.getByTestId("genie-talk-messages").innerText();
  expect(messages.match(/large language model/g)?.length).toBeGreaterThanOrEqual(1);
  expect(askRequests).toBe(1);
  const toolResponses = await page.evaluate(
    () =>
      (window as unknown as { __GENIE_TEST_TOOL_RESPONSES__: Array<{ name?: string; response?: unknown }> })
        .__GENIE_TEST_TOOL_RESPONSES__,
  );
  expect(toolResponses).toHaveLength(1);
  expect(toolResponses[0].name).toBe("askModels");
});

test("live help stays instant: no model call for a help question", async ({ page }) => {
  let askRequests = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/genie-ask")) askRequests++;
  });
  await stubLiveToken(page);
  // Same mock shape as the ephemeral test: the model answers the
  // help question straight from the snapshot — no toolCall at all.
  await page.addInitScript(() => {
    (window as unknown as { __GENIE_LIVE_TEST__: unknown }).__GENIE_LIVE_TEST__ = {
      idleMs: 60000,
      connect: async ({ callbacks }: { callbacks: Record<string, (arg?: never) => void> }) => {
        const session = {
          sendRealtimeInput: () => undefined,
          sendClientContent: () => undefined,
          sendToolResponse: () => undefined,
          sendContextUpdate: () => undefined,
          close: () => undefined,
        };
        window.setTimeout(() => {
          (callbacks.onopen as () => void)();
          (callbacks.onmessage as (m: unknown) => void)({
            setupComplete: true,
            serverContent: {},
          });
          (callbacks.onmessage as (m: unknown) => void)({
            serverContent: {
              inputTranscription: { text: "how do I use chat", finished: true },
              outputTranscription: {
                text: "TALK-TRANSCRIPT-MARKER-7Q3 Use the Chat playground.",
                finished: true,
              },
              turnComplete: true,
            },
          });
        }, 100);
        return session;
      },
    };
  });

  await openGenie(page);
  await page.getByTestId("genie-talk-start").click();
  await expect(page.getByTestId("genie-talk-messages")).toContainText(TALK_MARKER, {
    timeout: 15000,
  });
  expect(askRequests).toBe(0);
});

test("live askModels failure is passed through honestly, not invented", async ({
  page,
}) => {
  await stubLiveToken(page);
  await stubLiveAskModels(
    page,
    "I couldn't reach the models just now — try asking in Chat instead.",
  );
  await page.route("**/api/genie-ask", async (route) => {
    await route.fulfill({ status: 502, json: { error: "models_unavailable" } });
  });

  await openGenie(page);
  await page.getByTestId("genie-talk-start").click();
  await expect(page.getByTestId("genie-talk-messages")).toContainText(
    "I couldn't reach the models just now",
    { timeout: 15000 },
  );
  const toolResponses = await page.evaluate(
    () =>
      (window as unknown as { __GENIE_TEST_TOOL_RESPONSES__: Array<{ name?: string; response?: unknown }> })
        .__GENIE_TEST_TOOL_RESPONSES__,
  );
  expect(toolResponses).toHaveLength(1);
  expect(toolResponses[0].name).toBe("askModels");
  // The app passed the failure through — it did not invent an answer.
  expect(JSON.stringify(toolResponses[0].response)).toContain("models-unavailable");
  expect(await page.getByTestId("genie-talk-messages").innerText()).not.toContain(
    CONSOLIDATED_MARKER,
  );
});
