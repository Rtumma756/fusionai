"use client";

import { useEffect, useState } from "react";
import AccessGate from "@/components/AccessGate";
import ChatPlayground from "@/components/ChatPlayground";
import DocsStudio from "@/components/DocsStudio";
import Genie from "@/components/Genie";
import { CHAT_MODELS } from "@/lib/models";

type Mode = "chat" | "docs";

const MODE_KEY = "fusionai:mode:v1";
const STARTED_KEY = "fusionai:started:v1";

/** Small inline diagram: ask once, answers stream in side by side. */
function ChatDiagram() {
  return (
    <svg
      className="hero-diagram"
      viewBox="0 0 360 120"
      role="img"
      aria-label="Diagram: one question goes to three AI models, and their answers appear side by side"
    >
      <rect x="110" y="8" width="140" height="28" rx="14" fill="#175cd3" />
      <text x="180" y="27" textAnchor="middle" fill="#fff" fontSize="13" fontWeight="600">
        Ask once
      </text>
      <line x1="140" y1="36" x2="80" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      <line x1="180" y1="36" x2="180" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      <line x1="220" y1="36" x2="280" y2="62" stroke="#175cd3" strokeWidth="1.5" />
      {[
        { x: 20, label: "Gemini" },
        { x: 130, label: "Groq" },
        { x: 240, label: "OpenRouter" },
      ].map((b) => (
        <g key={b.label}>
          <rect x={b.x} y="62" width="100" height="50" rx="8" fill="#eff4ff" stroke="#175cd3" />
          <text x={b.x + 50} y="82" textAnchor="middle" fill="#175cd3" fontSize="12" fontWeight="600">
            {b.label}
          </text>
          <text x={b.x + 50} y="100" textAnchor="middle" fill="#667085" fontSize="11">
            answer
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Small inline diagram: the four Docs studio steps, in order. */
function DocsDiagram() {
  const steps = [
    { x: 5, label: "Upload", sub: "your file" },
    { x: 97, label: "Edit", sub: "AI edits" },
    { x: 189, label: "Changes", sub: "review diff" },
    { x: 281, label: "Download", sub: "final file" },
  ];
  return (
    <svg
      className="hero-diagram"
      viewBox="0 0 360 96"
      role="img"
      aria-label="Diagram: upload a document, edit it with AI, review the changes, then download the final file"
    >
      {steps.map((s, i) => (
        <g key={s.label}>
          <rect x={s.x} y="20" width="76" height="56" rx="8" fill="#eff4ff" stroke="#175cd3" />
          <text x={s.x + 38} y="44" textAnchor="middle" fill="#175cd3" fontSize="12" fontWeight="600">
            {s.label}
          </text>
          <text x={s.x + 38} y="62" textAnchor="middle" fill="#667085" fontSize="10">
            {s.sub}
          </text>
          {i < steps.length - 1 && (
            <text x={s.x + 84} y="52" textAnchor="middle" fill="#175cd3" fontSize="14" fontWeight="700">
              →
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("chat");
  const [started, setStarted] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(MODE_KEY);
      if (saved === "chat" || saved === "docs") setMode(saved);
      if (window.localStorage.getItem(STARTED_KEY) === "1") setStarted(true);
    } catch {
      // localStorage unavailable — defaults apply.
    }
  }, []);

  function setModeAndSave(next: Mode) {
    setMode(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {
      // Best-effort only.
    }
  }

  function getStarted() {
    setStarted(true);
    try {
      window.localStorage.setItem(STARTED_KEY, "1");
    } catch {
      // Best-effort only.
    }
  }

  function goHome() {
    setStarted(false);
    try {
      window.localStorage.removeItem(STARTED_KEY);
    } catch {
      // Best-effort only.
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand-row">
          <h1>FusionAI</h1>
          <span className="free-badge">Beta · Free tier · No card</span>
          <div
            className="mode-switcher"
            role="tablist"
            aria-label="Choose mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "chat"}
              className={mode === "chat" ? "active" : ""}
              onClick={() => setModeAndSave("chat")}
            >
              Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "docs"}
              className={mode === "docs" ? "active" : ""}
              onClick={() => setModeAndSave("docs")}
            >
              Docs
            </button>
          </div>
          {started && (
            <button type="button" className="home-link" onClick={goHome}>
              ← Home
            </button>
          )}
        </div>
      </header>
      <AccessGate />

      {!started ? (
        <>
          <div className="photo-band" aria-hidden="true" />
          <main className="hero" aria-label="Welcome">
          <p className="hero-line">
            {mode === "chat"
              ? "Ask once, compare answers from free AI models side by side."
              : "Upload a document, preview each AI edit before it is applied, then download the final file."}
          </p>
          <p className="hero-how">
            Pick Chat or Docs above, then press Get started — no account, no
            card.
          </p>
          {mode === "chat" ? <ChatDiagram /> : <DocsDiagram />}
          <button
            type="button"
            className="hero-cta"
            onClick={getStarted}
          >
            Get started
          </button>
          <p className="hero-note">
            Chat: compare free AI models. Docs: edit documents with AI.
          </p>
          </main>
        </>
      ) : (
        <>
          {mode === "chat" ? <ChatPlayground /> : <DocsStudio />}

          <footer className="app-footer">
            <span>
              Free tier · keys stay on the server — they never reach your
              browser.
            </span>{" "}
            <details className="footer-more">
              <summary>Learn more</summary>
              <p>
                Keys are read from server-only environment variables by{" "}
                <code>/api/chat</code> and <code>/api/edit</code>. Models:{" "}
                {CHAT_MODELS.map((m) => m.model).join(" · ")}
              </p>
            </details>
          </footer>
        </>
      )}
      <Genie mode={mode} />
    </div>
  );
}
