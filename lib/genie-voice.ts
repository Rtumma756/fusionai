/**
 * Voice helpers for FusionAI Genie — English only.
 *
 * Native device TTS is the first Hear-reply path: pick the best English
 * voice on the device, never a mismatched language. Voices load async,
 * so callers re-read getVoices() on every speak. When the device has no
 * English voice at all, the caller falls back to cloud TTS
 * (/api/genie-tts) instead of staying silent.
 */

export function speechLang(): string {
  return "en-IN";
}

/* ---------------- iOS push-to-talk (browser-voice fallback) ----------------
 *
 * iOS Safari rules (proven in Care Handover, Dec 1 2026 — see
 * ~/AGENTS.md): recognition.start() is allowed ONLY from a user
 * gesture — a timer auto-restart is refused with "not-allowed" and
 * must NEVER be reported as a blocked mic. iOS also ignores
 * `continuous`, so Talk is push-to-talk there: one tap = one
 * utterance, results accumulate in the transcript. Desktop keeps
 * continuous recognition with auto-restart, unchanged.
 */

/** True for iPhone/iPad/iPod, including iPadOS reporting a Mac UA. */
export function isIOSLike(
  userAgent: string,
  platform = "",
  maxTouchPoints = 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  // iPadOS 13+ Safari sends a desktop Macintosh UA; touch points
  // distinguish it from a real Mac.
  return /Macintosh/i.test(userAgent) && platform === "MacIntel" && maxTouchPoints > 1;
}

export interface RecognitionErrorOptions {
  /** The refused start came from a timer/after-speech restart, not a
   * user gesture — on iOS that refusal says nothing about mic
   * permission and must not be reported as a blocked mic. */
  fromTimerRestart?: boolean;
  /** Push-to-talk UI is showing, so "tap to talk" is the way back. */
  pushToTalk?: boolean;
}

/** Plain-language message for a SpeechRecognition error. Never
 * silently resets the button: every error names what happened and
 * what to do next. */
export function recognitionErrorMessage(
  error: string,
  opts: RecognitionErrorOptions = {},
): string {
  const tryAgain = opts.pushToTalk
    ? "Tap to talk to try again."
    : "End Talk and start it again to retry.";
  switch (error) {
    case "not-allowed":
    case "service-not-allowed":
      if (opts.fromTimerRestart) {
        // A non-gesture restart refusal is not proof the mic is
        // blocked (iOS refuses those outright) — say so honestly.
        return opts.pushToTalk
          ? "Listening paused — tap to talk to start listening again."
          : "Listening paused — end Talk and start it again to keep talking.";
      }
      return "Microphone blocked — allow mic access in the browser's site settings, then tap Start Talk again.";
    case "network":
      return `Speech recognition needs a connection — check Wi-Fi or mobile data. ${tryAgain}`;
    case "no-speech":
      return `I didn't hear anything — ${opts.pushToTalk ? "tap to talk and try again, a little closer to the mic." : "try again, a little closer to the mic."}`;
    case "audio-capture":
      return `No microphone was found — check your mic. ${tryAgain}`;
    case "aborted":
      return `Listening stopped. ${tryAgain}`;
    case "language-not-supported":
      return "Speech recognition isn't available for this language in this browser.";
    default:
      return `Listening hit a problem. ${tryAgain}`;
  }
}

export function rankVoices(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return voices
    .filter((v) => v.lang.toLowerCase().startsWith("en"))
    .map((v) => {
      const name = v.name.toLowerCase();
      let score = 0;
      if (name.includes("natural")) score += 40;
      if (name.includes("enhanced") || name.includes("premium")) score += 30;
      if (name.includes("google")) score += 20;
      if (v.lang.toLowerCase() === "en-in") score += 5;
      else if (v.lang.toLowerCase() === "en-us" || v.lang.toLowerCase() === "en-gb") score += 3;
      if (v.default) score += 1;
      return { voice: v, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((s) => s.voice);
}

/** Best English voice on the device, or null when the device has none. */
export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  return rankVoices(voices)[0] ?? null;
}

/** Does the device have any English voice at all? */
export function hasVoiceFor(voices: SpeechSynthesisVoice[]): boolean {
  return rankVoices(voices).length > 0;
}

/* ---------------- Speakable text (English only) ---------------- */

const EN_ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen",
];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function under100(n: number): string {
  if (n < 20) return EN_ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o === 0 ? EN_TENS[t] : `${EN_TENS[t]} ${EN_ONES[o]}`;
}

function integerToWords(n: number): string {
  if (n === 0) return "zero";
  if (n < 0) return `minus ${integerToWords(-n)}`;
  if (n < 100) return under100(n);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    const head = `${under100(h)} hundred`;
    return rest === 0 ? head : `${head} and ${integerToWords(rest)}`;
  }
  if (n < 1000000) {
    const th = Math.floor(n / 1000);
    const rest = n % 1000;
    const head = `${integerToWords(th)} thousand`;
    return rest === 0 ? head : `${head} ${integerToWords(rest)}`;
  }
  if (n < 1000000000) {
    const m = Math.floor(n / 1000000);
    const rest = n % 1000000;
    const head = `${integerToWords(m)} million`;
    return rest === 0 ? head : `${head} ${integerToWords(rest)}`;
  }
  const b = Math.floor(n / 1000000000);
  const rest = n % 1000000000;
  const head = `${integerToWords(b)} billion`;
  return rest === 0 ? head : `${head} ${integerToWords(rest)}`;
}

/** "41.2" -> "forty-one point two"; "-0.97" -> "minus zero point nine seven". */
export function numberToWords(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return integerToWords(value);
  const sign = value < 0 ? "minus " : "";
  const abs = Math.abs(value);
  const intPart = Math.floor(abs);
  const frac = String(abs).split(".")[1] ?? "";
  const digits = frac
    .split("")
    .map((d) => under100(Number(d)))
    .join(" ");
  return `${sign}${integerToWords(intPart)} point ${digits}`;
}

const SPELL_EXCEPTIONS = new Set(["PDF", "API", "AI", "BYOK"]);

/**
 * Turn written text into short speakable sentence chunks. The written
 * text is never modified — only the spoken copy.
 */
export function toSpeakableChunks(text: string): string[] {
  let s = text;
  s = s.replace(/https?:\/\/\S+/g, " ");
  s = s.replace(/[*#`_~|]/g, " ");
  s = s.replace(/\(([^)]*)\)/g, " $1 ");
  s = s.replace(/(\d)\s*[–—]\s*(\d)/g, "$1 to $2");
  s = s.replace(/[–—]/g, ", ");
  // Spell acronyms letter by letter ("GPT" -> "G P T"), except the ones
  // people say as words.
  s = s.replace(/\b[A-Z]{2,}\b/g, (tok) =>
    SPELL_EXCEPTIONS.has(tok) ? tok : tok.split("").join(" "),
  );
  // Percents: "78%" -> words + "percent".
  s = s.replace(/(-?[\d,]+(?:\.\d+)?)%/g, (_m, num: string) => {
    const v = parseFloat(num.replace(/,/g, ""));
    return ` ${numberToWords(v)} percent `;
  });
  // Remaining numbers -> words.
  s = s.replace(/-?\d[\d,]*(\.\d+)?/g, (tok) => {
    const v = parseFloat(tok.replace(/,/g, ""));
    return ` ${numberToWords(v)} `;
  });
  s = s.replace(/[%+<>=/\\]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return [];
  const sentences = s.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const chunks: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length <= 180) {
      chunks.push(sentence);
      continue;
    }
    let current = "";
    for (const part of sentence.split(/,\s*/)) {
      if ((current + ", " + part).trim().length > 180 && current) {
        chunks.push(current.trim());
        current = part;
      } else {
        current = current ? `${current}, ${part}` : part;
      }
    }
    if (current.trim()) chunks.push(current.trim());
  }
  return chunks.filter(Boolean);
}
