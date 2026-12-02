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
