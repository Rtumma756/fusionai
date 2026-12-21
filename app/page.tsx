import Link from "next/link";
import { CHAT_MODELS, MAX_MODELS_PER_PROMPT } from "@/lib/models";
import { MAX_FILE_BYTES } from "@/lib/docs/limits";
import { sharedLimiterConfigured } from "@/lib/rate-limit";

/**
 * FusionAI front door (W6 landing page pattern — see
 * ~/workspace/design-templates/TEMPLATES.md).
 *
 * The app itself lives at /app, unchanged. This page only introduces
 * it: hero + how it works in 3 steps + feature cards + the free note
 * + closing CTA. Every figure below is derived from the app's own
 * registry/limits, never hard-coded showcase numbers.
 */

const UPLOAD_MB = MAX_FILE_BYTES / (1024 * 1024);

const STEPS = [
  {
    n: "1",
    title: "Pick Chat or Docs",
    text: "Compare free AI models, or edit a document with AI.",
  },
  {
    n: "2",
    title: "Ask once — or upload",
    text: "One prompt to every model, or one file up to 25 MB.",
  },
  {
    n: "3",
    title: "Compare, preview, keep",
    text: "Answers side by side. Edits previewed before they land.",
  },
];

const FEATURES = [
  {
    title: "Compare side by side",
    text: `One prompt, up to ${MAX_MODELS_PER_PROMPT} free models, answers next to each other.`,
  },
  {
    title: "One failure never kills the others",
    text: "Each model answers on its own. A limit hit in one column stays in that column.",
  },
  {
    title: "Preview-first document edits",
    text: "Every AI edit shows as a diff first. Accept or reject — nothing lands unseen.",
  },
  {
    title: "Talk-only Genie help",
    text: "Ask out loud, get one spoken answer. Talk is never saved.",
  },
  {
    title: "Private by design",
    text: "Documents are parsed in your browser. Only the section you edit ever leaves it.",
  },
  {
    title: "Free — no billing",
    text: "Free tiers only. No account, no card, no paywall.",
  },
];

/** Small diagram: one question fans out to the free models. */
function FanOutDiagram() {
  const models = CHAT_MODELS.slice(0, MAX_MODELS_PER_PROMPT);
  return (
    <svg
      className="landing-diagram"
      viewBox="0 0 360 120"
      role="img"
      aria-label={`Diagram: one question goes to ${models
        .map((m) => m.label)
        .join(", ")}, and their answers appear side by side`}
    >
      <rect x="110" y="8" width="140" height="28" rx="14" fill="#175cd3" />
      <text x="180" y="27" textAnchor="middle" fill="#fff" fontSize="13" fontWeight="600">
        Ask once
      </text>
      <line x1="140" y1="36" x2="80" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      <line x1="180" y1="36" x2="180" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      <line x1="220" y1="36" x2="280" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      {models.map((m, i) => {
        const x = [20, 130, 240][i] ?? 20;
        const short = m.label.split(" (")[0];
        return (
          <g key={m.id}>
            <rect x={x} y="62" width="100" height="50" rx="8" fill="#eff4ff" stroke="#175cd3" />
            <text x={x + 50} y="82" textAnchor="middle" fill="#175cd3" fontSize="12" fontWeight="600">
              {short}
            </text>
            <text x={x + 50} y="100" textAnchor="middle" fill="#667085" fontSize="11">
              answer
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <span className="landing-brand">FusionAI <span className="beta-tag">Beta</span></span>
        <nav className="landing-links" aria-label="Page sections">
          <a href="#how">How it works</a>
          <a href="#features">Features</a>
        </nav>
        <Link href="/app" className="landing-nav-cta">
          Launch app
        </Link>
      </header>

      <main>
        <section className="landing-hero" aria-label="What FusionAI does">
          <p className="landing-badge">Beta · Free · No account · No card</p>
          <h1>Ask once. Compare free AI answers side by side.</h1>
          <p className="landing-value">
            Chat with free AI models together, or edit documents with AI —
            previewing every change before it lands.
          </p>
          <div className="landing-ctas">
            <Link href="/app" className="landing-cta-primary">
              Launch app
            </Link>
            <a href="#how" className="landing-cta-secondary">
              How it works
            </a>
          </div>
          <FanOutDiagram />
          <p className="landing-proof">
            <strong>
              {CHAT_MODELS.slice(0, MAX_MODELS_PER_PROMPT)
                .map((m) => m.label.split(" (")[0])
                .join(" · ")}
            </strong>{" "}
            · up to <strong>{MAX_MODELS_PER_PROMPT} per prompt</strong> ·
            documents up to <strong>{UPLOAD_MB} MB</strong> ·{" "}
            <strong>$0</strong>
          </p>
        </section>

        <section id="how" className="landing-section" aria-label="How it works">
          <h2>How it works</h2>
          <ol className="landing-steps">
            {STEPS.map((s) => (
              <li key={s.n} className="landing-step">
                <span className="landing-step-n" aria-hidden="true">
                  {s.n}
                </span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section
          id="features"
          className="landing-section"
          aria-label="Key features"
        >
          <h2>What you get</h2>
          <div className="landing-cards">
            {FEATURES.map((f) => (
              <article key={f.title} className="landing-card">
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="landing-free" aria-label="Free, no billing">
          <h2>Free — no billing, no paywall.</h2>
          <p>
            Free tiers only. No account, no card, no capped free minutes.
            Your documents stay in your browser. Fair-use limits apply
            per visitor
            {sharedLimiterConfigured()
              ? " — normally counted across the whole app by a shared limiter, with a daily ceiling per feature —"
              : " — counted per server instance on this deployment —"}
            but that is not a guaranteed spend cap, so a busy free
            tier can still run out for the day. When it does, the app
            says so plainly instead of pretending.
          </p>
        </section>

        <section className="landing-close" aria-label="Get started">
          <h2>Try it — it takes seconds.</h2>
          <Link href="/app" className="landing-cta-primary">
            Launch app
          </Link>
          <p className="landing-close-note">Beta · Free · No account · No card</p>
        </section>
      </main>

      <footer className="landing-footer">
        <span>FusionAI (Beta) — free multi-model chat &amp; document studio.</span>
      </footer>
    </div>
  );
}
