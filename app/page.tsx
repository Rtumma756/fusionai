"use client";

import { useEffect, useState } from "react";
import ChatPlayground from "@/components/ChatPlayground";
import DocsStudio from "@/components/DocsStudio";
import { CHAT_MODELS } from "@/lib/models";

type Mode = "chat" | "docs";

const MODE_KEY = "fusionai:mode:v1";

export default function Home() {
  const [mode, setMode] = useState<Mode>("chat");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(MODE_KEY);
      if (saved === "chat" || saved === "docs") setMode(saved);
    } catch {
      // localStorage unavailable — default to Chat.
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

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand-row">
          <h1>FusionAI</h1>
          <span className="free-badge">Free tier · No card</span>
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
        </div>
        <p className="tagline">
          {mode === "chat"
            ? "Ask once, compare answers from free AI models side by side."
            : "Upload a document, preview each AI edit before it is applied, then download the final file — with barely any tokens spent."}
        </p>
      </header>

      {mode === "chat" ? <ChatPlayground /> : <DocsStudio />}

      <footer className="app-footer">
        Keys are read from server-only environment variables by{" "}
        <code>/api/chat</code> and <code>/api/edit</code> — they never reach
        the browser. Models: {CHAT_MODELS.map((m) => m.model).join(" · ")}
      </footer>
    </div>
  );
}
