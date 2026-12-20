"use client";

/**
 * FusionAI Genie — floating help assistant (English only), TALK ONLY.
 *
 * There is NO Type mode: no text input, no typed messages, no chips.
 * The panel is a Talk session UI only — a live voice call with Genie.
 *
 * Voice path: Gemini Live first (lib/genie-live.ts, free tier,
 * ephemeral token from /api/genie-live-token — the key never reaches
 * the browser), falling back to the Web Speech API (browser voice) when
 * Live is not set up, busy, or fails — and the panel always says which
 * path is active, in plain words. There is NO typing fallback: if no
 * voice path works, the panel shows a plain notice naming the reason.
 * Where the browser has no SpeechRecognition at all, Talk says so
 * plainly. On iOS Safari the browser-voice fallback is push-to-talk
 * (gesture-only start, one tap = one utterance — see
 * startBrowserTalk); desktop keeps continuous recognition.
 *
 * Spoken answers come from lib/genie.ts (rule-based, no API key, no
 * backend, no cost) in browser-voice mode, or from the Live session
 * grounded on the app's own snapshot + the getAppSnapshot and askModels
 * tools. Genie is a HELP assistant first — it explains how FusionAI
 * works, and for questions outside the help content it asks the Chat
 * models underneath (POST /api/genie-ask) and speaks back ONE
 * consolidated answer. For a question about the open document, the
 * excerpt is loaded from IndexedDB and sent with the question — only
 * the excerpt travels, the document itself stays in the browser. It
 * never answers general questions, never writes content, never edits
 * a document. One big "End" button stops everything.
 *
 * STANDING RULE — Talk conversations are EPHEMERAL. Different people
 * may use Talk (the user may share an app link with different people),
 * so one person's Talk history must never be available to another.
 * Talk transcripts live in memory only (talkMsgs) while the session
 * runs and are discarded when it ends (End, idle auto-end, or panel
 * close) — they are NEVER written to localStorage or any persisted
 * store. Every Talk session starts fresh with no prior conversation
 * loaded. With no Type mode, there is no persisted chat history at
 * all: this component writes nothing to any storage.
 *
 * Real voice quality can only be confirmed on the user's own phone.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildLiveSnapshot,
  buildLiveSystemInstruction,
  executeAppSnapshot,
  fetchModelAnswer,
  FREE_TIER_NOTE,
  isDocContentQuestion,
  loadDocExcerpt,
  NO_DOC_TEXT,
  REDIRECT_TEXT,
  routeQuestion,
  type GenieContext,
} from "../lib/genie";
import {
  hasVoiceFor,
  isIOSLike,
  pickVoice,
  recognitionErrorMessage,
  speechLang,
  toSpeakableChunks,
} from "../lib/genie-voice";
import { playPcmAudio } from "../lib/genie-audio";
import {
  GenieLiveSession,
  liveTools,
  type LiveFailureKind,
  type LiveVoiceState,
} from "../lib/genie-live";
import { hasAnyByokKey, loadByokKeys } from "../lib/docs/byok";
import styles from "./Genie.module.css";

/** Silence after speech started that ends the user's turn in Talk mode. */
const SILENCE_MS = 1800;
/** Delay before restarting recognition after it ends on its own. */
const RESTART_MS = 400;
/** Consecutive recognition errors before auto-retry stops. */
const MAX_AUTO_RETRIES = 3;
/** iOS push-to-talk watchdog: no result/end/error within this long
 * after a tap means the silent hang (WebKit 321436) — recover to a
 * tappable state instead of spinning forever. */
const PTT_WATCHDOG_MS = 15_000;

interface Msg {
  id: number;
  role: "user" | "genie";
  text: string;
}

interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    length: number;
    0: { transcript: string };
  }>;
}

type RecognitionCtor = new () => RecognitionLike;

function getRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type VoicePath = "idle" | "live" | "browser";
type TalkPhase = "idle" | "starting" | "live" | "browser" | "ended";

export default function Genie({ mode }: { mode: "chat" | "docs" }) {
  const [open, setOpen] = useState(false);
  // Talk-only transcript: memory only, NEVER persisted (see header).
  // This component writes nothing to any storage.
  const [talkMsgs, setTalkMsgs] = useState<Msg[]>([]);
  const [voicePath, setVoicePath] = useState<VoicePath>("idle");
  const [talkPhase, setTalkPhase] = useState<TalkPhase>("idle");
  const [liveState, setLiveState] = useState<LiveVoiceState>("ended");
  const [talkNote, setTalkNote] = useState<string | null>(null);
  const [liveConfigured, setLiveConfigured] = useState<boolean | null>(null);
  const [liveUser, setLiveUser] = useState("");
  const [liveModel, setLiveModel] = useState("");
  const [browserHeard, setBrowserHeard] = useState("");
  // iOS push-to-talk (browser-voice fallback only).
  const [pushToTalk, setPushToTalk] = useState(false);
  const [pttState, setPttStateRaw] = useState<
    "ready" | "starting" | "listening" | "busy"
  >("ready");

  const idRef = useRef(1);
  const liveRef = useRef<GenieLiveSession | null>(null);
  const recRef = useRef<RecognitionLike | null>(null);
  const recActiveRef = useRef(false);
  const recRetriesRef = useRef(0);
  const recSpeakingRef = useRef(false);
  const recHeardRef = useRef("");
  const recSpeechStartedRef = useRef(false);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakStopRef = useRef<(() => void) | null>(null);
  const talkPhaseRef = useRef<TalkPhase>("idle");
  const pushToTalkRef = useRef(false);
  const pttStateRef = useRef<"ready" | "starting" | "listening" | "busy">("ready");
  const pttTapRef = useRef<(() => Promise<void>) | null>(null);
  const watchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressEndNoteRef = useRef(false);
  /** How the current recognition session was started — a refused
   * timer/after-speech restart must never read as a blocked mic. */
  const lastStartKindRef = useRef<
    "none" | "initial" | "gesture" | "timer" | "after-speech"
  >("none");
  const setPttState = useCallback(
    (v: "ready" | "starting" | "listening" | "busy") => {
      pttStateRef.current = v;
      setPttStateRaw(v);
    },
    [],
  );
  // Open-document excerpt, loaded lazily once per Talk session and
  // only when a document-content question needs it.
  const docExcerptRef = useRef<string | undefined>(undefined);
  const docExcerptLoadedRef = useRef(false);

  const nextId = useCallback(() => {
    idRef.current += 1;
    return idRef.current;
  }, []);

  const getCtx = useCallback((): GenieContext => {
    let byok = false;
    try {
      byok = hasAnyByokKey(loadByokKeys());
    } catch {
      byok = false;
    }
    return { mode, byokConfigured: byok };
  }, [mode]);

  /** Lazily load the open document's excerpt (once per Talk session)
   * — only when a document-content question actually needs it. */
  const getDocExcerpt = useCallback(async (): Promise<string | undefined> => {
    if (docExcerptLoadedRef.current) return docExcerptRef.current;
    docExcerptLoadedRef.current = true;
    docExcerptRef.current = await loadDocExcerpt();
    return docExcerptRef.current;
  }, []);

  const stopSpeaking = useCallback(() => {
    if (speakStopRef.current) {
      speakStopRef.current();
      speakStopRef.current = null;
    }
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* no synthesis — nothing to stop */
    }
  }, []);

  /** Speak text out loud (browser-voice Talk replies). Native device
   * English voice first; cloud TTS when the device has no English
   * voice; an honest note when neither works. Calls onDone when the
   * reply finishes (or is stopped). */
  const speakText = useCallback(
    (text: string, onDone?: () => void) => {
      stopSpeaking();
      const chunks = toSpeakableChunks(text);
      if (!chunks.length) {
        onDone?.();
        return;
      }
      const finish = () => {
        speakStopRef.current = null;
        onDone?.();
      };
      const speakCloud = async () => {
        try {
          const res = await fetch("/api/genie-tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: chunks.join(" ").slice(0, 3000),
              lang: "en",
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = (await res.json()) as {
            audio?: string;
            sampleRate?: number;
          };
          if (!data.audio) throw new Error("no audio");
          const stop = playPcmAudio(data.audio, data.sampleRate ?? 24000, finish);
          if (!stop) throw new Error("playback failed");
          speakStopRef.current = stop;
        } catch {
          setTalkNote(
            "No voice is available on this device to read the reply out loud — the reply is shown above as text.",
          );
          finish();
        }
      };
      let voices: SpeechSynthesisVoice[] = [];
      try {
        voices = window.speechSynthesis?.getVoices() ?? [];
      } catch {
        voices = [];
      }
      if (hasVoiceFor(voices)) {
        const voice = pickVoice(voices);
        let i = 0;
        const speakNext = () => {
          if (i >= chunks.length) {
            finish();
            return;
          }
          try {
            const u = new SpeechSynthesisUtterance(chunks[i]);
            i++;
            u.lang = speechLang();
            if (voice) u.voice = voice;
            u.onend = speakNext;
            u.onerror = () => finish();
            window.speechSynthesis.speak(u);
          } catch {
            finish();
          }
        };
        speakStopRef.current = () => {
          try {
            window.speechSynthesis?.cancel();
          } catch {
            /* ignore */
          }
        };
        speakNext();
      } else {
        // No native English voice — cloud TTS instead of silence.
        void speakCloud();
      }
    },
    [stopSpeaking],
  );

  /* ---- Talk teardown: ends everything and DISCARDS the Talk
   * transcript (memory only — never persisted). ---- */
  const endTalk = useCallback(
    (note?: string | null) => {
      recActiveRef.current = false;
      recRetriesRef.current = 0;
      recSpeakingRef.current = false;
      pushToTalkRef.current = false;
      setPushToTalk(false);
      setPttState("ready");
      pttTapRef.current = null;
      lastStartKindRef.current = "none";
      suppressEndNoteRef.current = false;
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      if (silenceTimerRef.current) {
        clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = null;
      }
      if (recRef.current) {
        try {
          recRef.current.onresult = null;
          recRef.current.onerror = null;
          recRef.current.onend = null;
          recRef.current.abort();
        } catch {
          /* ignore */
        }
        recRef.current = null;
      }
      if (liveRef.current) {
        liveRef.current.end("user");
        liveRef.current = null;
      }
      stopSpeaking();
      setTalkMsgs([]);
      setLiveUser("");
      setLiveModel("");
      setBrowserHeard("");
      recHeardRef.current = "";
      recSpeechStartedRef.current = false;
      docExcerptRef.current = undefined;
      docExcerptLoadedRef.current = false;
      setLiveState("ended");
      setVoicePath("idle");
      setTalkPhase("ended");
      talkPhaseRef.current = "ended";
      if (note !== undefined) setTalkNote(note);
    },
    [setPttState, stopSpeaking],
  );

  // Closing the panel (or unmounting) ends Talk and discards its
  // transcript — a Talk session never survives the panel.
  useEffect(() => {
    if (!open) {
      if (talkPhaseRef.current !== "idle" && talkPhaseRef.current !== "ended") {
        endTalk(null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open ]);

  useEffect(() => () => endTalk(null), [endTalk]);

  /* ---- Talk: browser-voice fallback ----
   *
   * Desktop: continuous recognition with auto-restart (unchanged).
   * iOS Safari: push-to-talk. iOS allows recognition.start() ONLY
   * from a user gesture and ignores `continuous`, so nothing
   * auto-starts or timer-restarts there — the user taps "Tap to
   * talk" for each utterance, results accumulate in the transcript,
   * and after Genie replies the button waits for the next tap. The
   * mic is primed with getUserMedia before start() (iOS 18
   * grant-abort), errors are plain language, a non-gesture restart
   * refusal is never reported as a blocked mic, and a 15s watchdog
   * recovers the silent hang iOS can hit after audio playback
   * (WebKit bug 321436). Real iPhone mic behaviour is a phone test.
   */
  const startBrowserTalk = useCallback(
    (reason?: string) => {
      const Ctor = getRecognitionCtor();
      const unavailable = () => {
        setTalkNote(
          "Talk isn't available in this browser — it has no speech recognition, so Genie can't listen here.",
        );
        setTalkPhase("ended");
        talkPhaseRef.current = "ended";
        setVoicePath("idle");
        setPushToTalk(false);
        pushToTalkRef.current = false;
      };
      if (!Ctor) {
        unavailable();
        return;
      }
      let rec: RecognitionLike;
      try {
        rec = new Ctor();
      } catch {
        unavailable();
        return;
      }
      const ios = isIOSLike(
        navigator.userAgent,
        navigator.platform,
        navigator.maxTouchPoints,
      );
      rec.lang = speechLang();
      rec.interimResults = true;
      // iOS ignores continuous; asking for it invites the one-shot
      // session ending mid-turn with no clean utterance boundary.
      rec.continuous = !ios;
      rec.maxAlternatives = 1;
      recRef.current = rec;
      recActiveRef.current = true;
      recRetriesRef.current = 0;
      recHeardRef.current = "";
      recSpeechStartedRef.current = false;
      recSpeakingRef.current = false;
      pushToTalkRef.current = ios;
      setPushToTalk(ios);
      setPttState("ready");
      setVoicePath("browser");
      setTalkPhase("browser");
      talkPhaseRef.current = "browser";
      setBrowserHeard("");
      setTalkNote(
        ios
          ? [reason, "On iPhone and iPad, tap “Tap to talk” each time you speak — one tap, one question."]
              .filter(Boolean)
              .join(" ")
          : (reason ?? null),
      );

      const clearWatchdog = () => {
        if (watchdogTimerRef.current) {
          clearTimeout(watchdogTimerRef.current);
          watchdogTimerRef.current = null;
        }
      };
      const armWatchdog = () => {
        if (!ios) return;
        clearWatchdog();
        // Test hook only (mirrors __GENIE_LIVE_TEST__): lets the
        // suite prove watchdog recovery without waiting 15s.
        const override = (
          window as unknown as { __GENIE_PTT_WATCHDOG_MS__?: unknown }
        ).__GENIE_PTT_WATCHDOG_MS__;
        const ms =
          typeof override === "number" && override > 0
            ? override
            : PTT_WATCHDOG_MS;
        watchdogTimerRef.current = setTimeout(() => {
          watchdogTimerRef.current = null;
          if (!recActiveRef.current || recSpeakingRef.current) return;
          // Silent hang: no result, no end, no error. Recover to a
          // tappable state — never claim the mic is blocked.
          try {
            rec.abort();
          } catch {
            /* ignore */
          }
          lastStartKindRef.current = "none";
          if (recHeardRef.current.trim()) {
            finishBrowserTurn();
          } else {
            setPttState("ready");
            setTalkNote("Listening didn't start — tap to talk again.");
          }
        }, ms);
      };

      const answerAndSpeak = (reply: string) => {
        const genieMsg: Msg = { id: nextId(), role: "genie", text: reply };
        // Memory only — Talk turns are never persisted.
        setTalkMsgs((prev) => [...prev, genieMsg]);
        recSpeakingRef.current = true;
        if (ios) setPttState("busy");
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
        speakText(reply, () => {
          recSpeakingRef.current = false;
          if (!recActiveRef.current) return;
          if (ios) {
            // No auto-restart: iOS only allows start() from a tap.
            setPttState("ready");
            setTalkNote("Tap to talk to ask another question.");
            return;
          }
          lastStartKindRef.current = "after-speech";
          try {
            rec.start();
          } catch {
            /* recognition will restart via onend */
          }
        });
      };

      const finishBrowserTurn = () => {
        const heard = recHeardRef.current.trim();
        recHeardRef.current = "";
        recSpeechStartedRef.current = false;
        setBrowserHeard("");
        clearWatchdog();
        if (!heard) {
          if (ios) setPttState("ready");
          return;
        }
        const userMsg: Msg = { id: nextId(), role: "user", text: heard };
        // Memory only — Talk turns are never persisted.
        setTalkMsgs((prev) => [...prev, userMsg]);
        const routed = routeQuestion(heard, getCtx());
        if (routed.type !== "models") {
          answerAndSpeak(routed.text);
          return;
        }
        // Models path: stop listening, then — for a document-content
        // question — load the open document's excerpt first. No
        // document open means an honest answer, not a model call.
        // Then show the wait honestly and speak the single
        // consolidated answer.
        recSpeakingRef.current = true;
        if (ios) setPttState("busy");
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
        void (async () => {
          const isDocQ = isDocContentQuestion(routed.question);
          const excerpt = isDocQ ? await getDocExcerpt() : undefined;
          if (!recActiveRef.current) return;
          if (isDocQ && !excerpt) {
            answerAndSpeak(NO_DOC_TEXT);
            return;
          }
          setTalkNote("Checking the models…");
          const res = await fetchModelAnswer(routed.question, excerpt);
          if (!recActiveRef.current) return;
          setTalkNote(null);
          if (!res.ok) {
            answerAndSpeak(
              res.error === "no-models"
                ? "The Chat models aren't set up yet, so I can't check them — ask in Chat instead, once the models are configured."
                : res.error === "rate-limited"
                  ? "Too many questions just now — wait a minute, then ask again."
                  : "I couldn't reach the models just now — try asking in Chat instead.",
            );
            return;
          }
          if (res.result.outOfScope) {
            answerAndSpeak(REDIRECT_TEXT);
            return;
          }
          answerAndSpeak(res.result.answer);
        })();
      };

      rec.onresult = (e) => {
        if (!recActiveRef.current) return;
        clearWatchdog(); // alive — no silent hang
        recRetriesRef.current = 0;
        let interim = "";
        let finalText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (!res || !res[0]) continue;
          if (res.isFinal) finalText += res[0].transcript;
          else interim += res[0].transcript;
        }
        if (finalText) {
          // One tap = one utterance; finals accumulate within it,
          // and turns accumulate in the transcript across taps.
          recHeardRef.current = (recHeardRef.current + " " + finalText).trim();
          recSpeechStartedRef.current = true;
        }
        setBrowserHeard(
          (recHeardRef.current + (interim ? ` ${interim}` : "")).trim(),
        );
        if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = setTimeout(() => {
          if (recActiveRef.current && recSpeechStartedRef.current) {
            finishBrowserTurn();
          }
        }, SILENCE_MS);
      };
      rec.onerror = (e) => {
        if (!recActiveRef.current || recSpeakingRef.current) return;
        clearWatchdog();
        const fromTimerRestart =
          lastStartKindRef.current === "timer" ||
          lastStartKindRef.current === "after-speech" ||
          lastStartKindRef.current === "none";
        lastStartKindRef.current = "none";
        // onend usually follows an error; it must not overwrite the
        // plain-language note set here.
        suppressEndNoteRef.current = true;
        if (ios) {
          if (
            (e.error === "not-allowed" || e.error === "service-not-allowed") &&
            !fromTimerRestart
          ) {
            // Refused even from the tap itself: genuinely blocked.
            endTalk(recognitionErrorMessage(e.error, { pushToTalk: true }));
            return;
          }
          setPttState("ready");
          setTalkNote(
            recognitionErrorMessage(e.error, {
              fromTimerRestart,
              pushToTalk: true,
            }),
          );
          return;
        }
        if (
          (e.error === "not-allowed" || e.error === "service-not-allowed") &&
          !fromTimerRestart
        ) {
          endTalk(recognitionErrorMessage(e.error));
          return;
        }
        recRetriesRef.current += 1;
        if (recRetriesRef.current > MAX_AUTO_RETRIES) {
          endTalk("Talk kept failing to listen, so it stopped.");
        } else if (fromTimerRestart && e.error === "not-allowed") {
          // Never report a timer-restart refusal as a blocked mic.
          setTalkNote(recognitionErrorMessage(e.error, { fromTimerRestart }));
        }
        // Otherwise onend restarts listening automatically.
      };
      rec.onend = () => {
        clearWatchdog();
        if (!recActiveRef.current || recSpeakingRef.current) return;
        if (ios) {
          // One utterance is over. Finish the turn from what was
          // heard; never timer-restart (iOS would refuse it).
          lastStartKindRef.current = "none";
          if (recHeardRef.current.trim()) {
            finishBrowserTurn();
          } else {
            setPttState("ready");
            if (!suppressEndNoteRef.current) {
              setTalkNote("I didn't hear anything — tap to talk and try again.");
            }
          }
          suppressEndNoteRef.current = false;
          return;
        }
        window.setTimeout(() => {
          if (!recActiveRef.current || recSpeakingRef.current) return;
          lastStartKindRef.current = "timer";
          try {
            rec.start();
          } catch {
            /* will retry on next onend */
          }
        }, RESTART_MS);
      };

      if (ios) {
        // Gesture-only start: wait for the tap. The tap handler
        // primes the mic, then starts recognition for one utterance.
        pttTapRef.current = async () => {
          if (!recActiveRef.current || recSpeakingRef.current) return;
          if (pttStateRef.current === "listening") {
            // Tap when done: stop and let onend finish the turn.
            try {
              rec.stop();
            } catch {
              /* ignore */
            }
            armWatchdog();
            return;
          }
          if (pttStateRef.current !== "ready") return;
          setTalkNote(null);
          setPttState("starting");
          suppressEndNoteRef.current = false;
          // Prime the mic before start() (iOS 18 grant-abort): ask
          // for the stream, release it at once, then recognise.
          try {
            const stream = await navigator.mediaDevices?.getUserMedia({
              audio: true,
            });
            stream?.getTracks().forEach((t) => t.stop());
          } catch (err) {
            if (!recActiveRef.current) return;
            setPttState("ready");
            const name =
              err && typeof err === "object" && "name" in err
                ? String((err as { name?: unknown }).name)
                : "";
            if (name === "NotAllowedError" || name === "SecurityError") {
              endTalk(
                "Microphone blocked — allow mic access in the browser's site settings, then tap Start Talk again.",
              );
            } else {
              setTalkNote(
                "The microphone couldn't be opened — check it isn't in use by another app. Tap to talk to try again.",
              );
            }
            return;
          }
          if (!recActiveRef.current) return;
          lastStartKindRef.current = "gesture";
          setPttState("listening");
          armWatchdog();
          try {
            rec.start();
          } catch {
            clearWatchdog();
            lastStartKindRef.current = "none";
            setPttState("ready");
            setTalkNote("Listening couldn't start — tap to talk again.");
          }
        };
        return;
      }

      lastStartKindRef.current = "initial";
      try {
        rec.start();
      } catch {
        setTalkNote("Talk couldn't start listening in this browser.");
        setTalkPhase("ended");
        talkPhaseRef.current = "ended";
        setVoicePath("idle");
      }
    },
    [endTalk, getCtx, getDocExcerpt, nextId, setPttState, speakText],
  );

  /* ---- Talk: Gemini Live first ---- */
  const startLiveTalk = useCallback(async () => {
    setTalkPhase("starting");
    talkPhaseRef.current = "starting";
    setTalkNote(null);
    setLiveState("connecting");
    const ctx = getCtx();
    const snapshot = buildLiveSnapshot(ctx);
    const instruction = buildLiveSystemInstruction(snapshot);
    const fetchToken = async (model: string) => {
      try {
        const res = await fetch("/api/genie-live-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model }),
        });
        if (res.status === 503) return { error: "no-key" };
        if (res.status === 429) return { error: "rate-limited" };
        if (!res.ok) return { error: "unavailable" };
        const data = (await res.json()) as { token?: string };
        return data.token ? { token: data.token } : { error: "unavailable" };
      } catch {
        return { error: "unavailable" };
      }
    };
    const session = new GenieLiveSession({
      fetchToken,
      systemInstruction: instruction,
      tools: liveTools(),
      onToolCall: async (name, args) => {
        if (name === "getAppSnapshot") return executeAppSnapshot(getCtx(), args);
        if (name === "askModels") {
          const question = typeof args.question === "string" ? args.question : "";
          if (!question.trim()) return { error: "no question given" };
          // Document-content questions carry the open document's
          // excerpt; no document open is an honest error, not a
          // model call.
          const isDocQ = isDocContentQuestion(question);
          const excerpt = isDocQ ? await getDocExcerpt() : undefined;
          if (isDocQ && !excerpt) return { error: "no-document-open" };
          setTalkNote("Checking the models…");
          try {
            const res = await fetchModelAnswer(question, excerpt);
            if (liveRef.current) setTalkNote(null);
            if (!res.ok) {
              return {
                error:
                  res.error === "no-models"
                    ? "models-not-configured"
                    : res.error === "rate-limited"
                      ? "too-many-questions-wait-a-minute"
                      : "models-unavailable",
              };
            }
            return {
              answer: res.result.answer,
              modelsUsed: res.result.modelsUsed,
              disagreed: res.result.disagreed,
              outOfScope: res.result.outOfScope,
            };
          } catch {
            if (liveRef.current) setTalkNote(null);
            return { error: "models-unavailable" };
          }
        }
        return { error: "unknown tool" };
      },
      callbacks: {
        onState: (s) => setLiveState(s),
        onUserTranscript: (text) => setLiveUser(text),
        onModelTranscript: (text) => setLiveModel(text),
        onTurnComplete: (userText, modelText) => {
          const turns: Msg[] = [];
          if (userText) turns.push({ id: nextId(), role: "user", text: userText });
          if (modelText) turns.push({ id: nextId(), role: "genie", text: modelText });
          // Memory only — Talk turns are never persisted.
          if (turns.length) setTalkMsgs((prev) => [...prev, ...turns]);
          setLiveUser("");
          setLiveModel("");
        },
        onFailure: (kind: LiveFailureKind) => {
          liveRef.current = null;
          if (kind === "mic-denied") {
            endTalk(
              "Microphone blocked — allow mic access in the browser's site settings, then tap Start Talk again.",
            );
          } else if (kind === "no-key") {
            startBrowserTalk(
              "Live voice isn't set up yet (the voice key is still to be added). Using browser voice instead.",
            );
          } else if (kind === "rate-limited") {
            startBrowserTalk(
              "Live voice is busy right now (free-tier limit). Using browser voice instead.",
            );
          } else {
            startBrowserTalk("Live voice couldn't connect. Using browser voice instead.");
          }
        },
        onIdleEnd: () => {
          endTalk("Talk ended after a minute of silence. Your Talk transcript was discarded — Talk never saves history.");
        },
      },
    });
    liveRef.current = session;
    setVoicePath("live");
    setTalkPhase("live");
    talkPhaseRef.current = "live";
    await session.start();
  }, [endTalk, getCtx, getDocExcerpt, nextId, startBrowserTalk]);

  const startTalk = useCallback(async () => {
    // Every Talk session starts fresh — no prior conversation loaded.
    setTalkMsgs([]);
    setLiveUser("");
    setLiveModel("");
    setBrowserHeard("");
    setTalkNote(null);
    // Decide the path before asking for the mic, so the panel can say
    // honestly which voice is active.
    let configured: boolean | null = liveConfigured;
    if (configured === null) {
      try {
        const res = await fetch("/api/genie-live-token");
        if (res.ok) {
          const data = (await res.json()) as { configured?: boolean };
          configured = Boolean(data.configured);
          setLiveConfigured(configured);
        }
      } catch {
        configured = false;
      }
    }
    if (configured) {
      await startLiveTalk();
    } else {
      startBrowserTalk(
        "Live voice isn't set up yet (the voice key is still to be added). Using browser voice instead.",
      );
    }
  }, [liveConfigured, startBrowserTalk, startLiveTalk]);

  const openPanel = useCallback(() => {
    setOpen(true);
    setTalkNote(null);
    // Warm the configured check so Talk can state its path on entry.
    if (liveConfigured === null) {
      fetch("/api/genie-live-token")
        .then((res) => (res.ok ? res.json() : { configured: false }))
        .then((data) => setLiveConfigured(Boolean((data as { configured?: boolean }).configured)))
        .catch(() => setLiveConfigured(false));
    }
  }, [liveConfigured]);

  const closePanel = useCallback(() => {
    endTalk(null);
    setOpen(false);
  }, [endTalk]);

  const voicePathLabel =
    voicePath === "live"
      ? "Live voice (Gemini)"
      : voicePath === "browser"
        ? "Browser voice"
        : "Talk only (voice)";

  const talkStatus =
    talkPhase === "starting"
      ? "Connecting…"
      : talkPhase === "live"
        ? liveState === "connecting"
          ? "Connecting…"
          : liveState === "listening"
            ? "Listening…"
            : liveState === "speaking"
              ? "Genie is speaking…"
              : "Talk ended"
        : talkPhase === "browser"
          ? pushToTalk
            ? pttState === "listening"
              ? "Listening — tap when done"
              : pttState === "busy"
                ? "Genie is answering…"
                : "Tap to talk (browser voice)"
            : "Listening (browser voice)…"
          : talkPhase === "ended"
            ? "Talk ended"
            : "Talk is off";

  return (
    <>
      {/* The FAB hides while the panel is open: the panel has its own
          close button, and the pill would otherwise sit underneath it
          covering page content. */}
      {!open && (
        <button
          type="button"
          className={styles.fab}
          onClick={openPanel}
          aria-label="Talk to Genie for help"
          data-testid="genie-button"
        >
          Genie
        </button>
      )}
      {open && (
        <section
          className={styles.panel}
          role="dialog"
          aria-label="Genie — FusionAI voice helper"
          data-testid="genie-panel"
        >
          <header className={styles.header}>
            <div>
              <strong>Genie</strong>
              <span className={styles.subtitle}>FusionAI voice helper — English only</span>
            </div>
            <button
              type="button"
              className={styles.close}
              onClick={closePanel}
              aria-label="Close Genie"
            >
              ✕
            </button>
          </header>

          <p className={styles.voicePath} data-testid="genie-voice-path">
            {voicePathLabel}
            {talkPhase !== "idle" ? ` — ${talkStatus}` : ""}
          </p>

          <div className={styles.messages} data-testid="genie-talk-messages">
            {talkMsgs.length === 0 && (
              <p className={styles.talkHint}>
                Talk is a live voice call with Genie. Ask how to use
                FusionAI — Chat, Docs, models, BYOK, limits — or ask
                about the models themselves or your open document, and
                Genie will check them and speak back one answer. Talk
                conversations are never saved: when the call ends, the
                transcript is discarded.
              </p>
            )}
            {talkMsgs.map((m) => (
              <div
                key={m.id}
                className={m.role === "user" ? styles.userMsg : styles.genieMsg}
              >
                <p>{m.text}</p>
              </div>
            ))}
            {(liveUser || liveModel || browserHeard) && (
              <div className={styles.genieMsg}>
                {liveUser && <p>…{liveUser}</p>}
                {liveModel && <p>{liveModel}</p>}
                {browserHeard && <p>Heard: {browserHeard}</p>}
              </div>
            )}
          </div>
          {talkNote && (
            <p className={styles.note} data-testid="genie-talk-note">
              {talkNote}
            </p>
          )}
          {talkPhase === "idle" || talkPhase === "ended" ? (
            <button
              type="button"
              className={styles.talkStart}
              onClick={() => void startTalk()}
              data-testid="genie-talk-start"
            >
              Start Talk
            </button>
          ) : (
            <>
              {talkPhase === "browser" && pushToTalk && (
                <button
                  type="button"
                  className={styles.talkPtt}
                  onClick={() => void pttTapRef.current?.()}
                  disabled={pttState === "starting" || pttState === "busy"}
                  data-testid="genie-ptt"
                >
                  {pttState === "listening"
                    ? "Listening… tap when done"
                    : pttState === "starting"
                      ? "Starting mic…"
                      : pttState === "busy"
                        ? "Genie is answering…"
                        : "Tap to talk"}
                </button>
              )}
              <button
                type="button"
                className={styles.talkEnd}
                onClick={() => endTalk("Talk ended. Your Talk transcript was discarded — Talk never saves history.")}
                data-testid="genie-talk-end"
              >
                End Talk
              </button>
            </>
          )}
          <p className={styles.talkIdle}>
            Talk ends by itself after a minute of silence.
          </p>

          <p className={styles.freeTier} data-testid="genie-free-tier">{FREE_TIER_NOTE}</p>
          <details className={styles.learnMore}>
            <summary>Learn more</summary>
            <p>
              Live voice runs on Gemini&apos;s free tier, so Google may use
              audio to improve its products. A paid plan (about $0.84/month)
              keeps it private. Talk conversations are never saved.
            </p>
          </details>
        </section>
      )}
    </>
  );
}
