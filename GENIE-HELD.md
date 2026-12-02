# Genie on FusionAI — LIVE (Dec 2, 2026)

**Status: LIVE.** The user gave the go-ahead Dec 2, 2026 ("Take my approval on
things you need") — the FusionAI half of the approval open since Nov 29.
Built with the NEW Talk-only pattern (no Type mode, no text input, no chips):
Gemini Live first via /api/genie-live-token, browser-voice fallback, no typing
fallback, free-tier note + Learn more, transcripts memory-only and discarded
on End/panel close. HELP assistant only — answers from the app's own registry
(models, fallback cascade, BYOK, upload cap, storage); general questions and
document edits are redirected to Chat/Docs. English only, no language toggle.

Playwright suite tests/genie.spec.ts: 19/19 green (token route, Talk-only panel,
fallback honesty, ephemeral transcript, 390px, models upgrade, plus the four
optimizations below). Real voice quality can only be confirmed on the user's
own phone.

## Upgrade (Dec 2, 2026 — user: "Do what works best"): Genie asks the models

Help questions still answer instantly from the knowledge base, no model call.
For questions outside the help content — about FusionAI, its models, or the
user's document — Genie now asks the Chat models underneath (POST
/api/genie-ask: same free Gemini / Groq / OpenRouter models, fan-out +
one consolidated spoken answer, disagreement noted briefly). The
consolidator is the scope judge: general questions get OUT_OF_SCOPE and the
panel redirects to Chat. Both voice paths use it (askModels tool in Live,
routeQuestion in browser voice) with a "Checking the models…" state. If no
model replies, Genie says so plainly. Talk-only, memory-only transcripts,
free-tier note unchanged. Commit e081ae7.

## Optimizations (Dec 2, 2026 — user: "Yes complete it"): all four done

1. Document wired in: a question about the open document's content goes to
   the models with a bounded excerpt (max 4,000 chars, loaded from IndexedDB
   only when asked; the document itself stays in the browser). No document
   open means an honest answer, not a model call. Commit below.
2. Pre-filter: an obviously out-of-scope question is rejected with zero model
   calls. Conservative — any FusionAI anchor forces the fan-out, and the
   consolidator still judges ambiguous cases.
3. Word-boundary keyword matching in routeQuestion: "pays attention" no
   longer matches the "pay" limit keyword, "this" no longer matches the "hi"
   greeting. Regression tests included.
4. Fast path: when the fan-out answers agree nearly verbatim (token overlap
   ≥ 0.8 on every pair), the longest answer is spoken as-is — the
   consolidation call is skipped and the answer arrives one round-trip
   sooner. One spoken answer still, disagreements still go through
   consolidation.

## Original hold note (Nov 29, 2026 — superseded by the Dec 2 go-ahead)
verdict "very bad" (language toggle doesn't switch anything; speech recognition
is bad). A separate agent is redesigning the IndiaInvest Genie into two clean
modes (Type: text only; Talk: call-like live conversation with silence-based
turn-taking, pause recognition while speaking, big End button) with a working
language toggle. Do NOT copy the current Genie code (IndiaInvest commit
6e3984e) into this app. Only add Genie once the redesigned IndiaInvest Genie
is pushed and live-verified, using the NEW pattern (new commit hash + what
changed, to be supplied by the parent).

## FusionAI Genie: ENGLISH ONLY (user-confirmed Nov 29, 2026)

- English-only knowledge base. No Telugu/Gujarati replies.
- No language toggle/switcher in the Genie panel.
- English recognition (en-IN) and English TTS only.
- Only IndiaInvest keeps all three languages (EN/TE/GU with auto-detection).

## What was already removed from this repo

Two localStorage snapshot effects written in anticipation of Genie
(`fusionai:genie-doc:v1` in DocsStudio, `fusionai:genie-chat:v1` in
ChatPlayground) were removed again in the UI-pass commit — no Genie code,
references, or snapshots remain in this repo. Verify with:
`grep -rn -i genie app components lib` (should match nothing except
"Gemini Nano" comments).
