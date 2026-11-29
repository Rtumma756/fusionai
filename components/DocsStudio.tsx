"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DocChange, DocKind, DocModel, Section } from "@/lib/docs/types";
import { detectKind, MAX_FILE_BYTES, parseFile } from "@/lib/docs/parse";
import { MAX_SECTION_CHARS } from "@/lib/docs/sectioning";
import { estimateTokens } from "@/lib/docs/tokens";
import { wordDiff, countChangedWords } from "@/lib/docs/diff";
import {
  buildDocxFile,
  buildPdfFile,
  buildXlsxFile,
} from "@/lib/docs/generate";
import {
  loadByokKeys,
  saveByokKeys,
  clearByokKeys,
  hasAnyByokKey,
  editWithByok,
  firstByokModelId,
  type ByokKeys,
} from "@/lib/docs/byok";
import { tryOnDeviceEdit, WEBLLM_OPT_IN_KEY } from "@/lib/docs/ondevice";
import {
  saveWork,
  loadWork,
  clearWork,
  getCachedEdit,
  setCachedEdit,
  hashEditKey,
} from "@/lib/docs/store";

interface Toast {
  id: number;
  message: string;
  kind: "info" | "success" | "error";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Tracked-change rendering: green <ins> for added words, red <del> for removed. */
function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
  const parts = useMemo(() => wordDiff(oldText, newText), [oldText, newText]);
  const changed = useMemo(() => countChangedWords(parts), [parts]);
  if (changed === 0) {
    return (
      <p className="docs-diff-note">
        The model returned this section unchanged — no words differ.
      </p>
    );
  }
  return (
    <div>
      <p className="docs-diff-note">
        ~{changed} word{changed === 1 ? "" : "s"} changed — green is added,
        red strikethrough is removed.
      </p>
      <div className="docs-diff">
        {parts.map((p, i) =>
          p.added ? (
            <ins key={i}>{p.value}</ins>
          ) : p.removed ? (
            <del key={i}>{p.value}</del>
          ) : (
            <span key={i}>{p.value}</span>
          ),
        )}
      </div>
    </div>
  );
}

/** XLSX change preview: old vs new cells in a small table, changed cells highlighted. */
function SheetDiffTable({
  oldText,
  newText,
}: {
  oldText: string;
  newText: string;
}) {
  const oldRows = useMemo(
    () => oldText.split("\n").map((r) => r.split("\t")),
    [oldText],
  );
  const newRows = useMemo(
    () => newText.split("\n").map((r) => r.split("\t")),
    [newText],
  );
  const rowCount = Math.max(oldRows.length, newRows.length);
  const colCount = Math.max(
    1,
    ...oldRows.map((r) => r.length),
    ...newRows.map((r) => r.length),
  );
  let changed = 0;
  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      if ((oldRows[r]?.[c] ?? "") !== (newRows[r]?.[c] ?? "")) changed++;
    }
  }
  return (
    <div>
      <p className="docs-diff-note">
        {changed} cell{changed === 1 ? "" : "s"} changed — highlighted cells
        are the new values.
      </p>
      <div className="table-responsive">
        <table className="table table-sm docs-sheet-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              {Array.from({ length: colCount }, (_, c) => (
                <th key={c} scope="col">
                  {String.fromCharCode(65 + (c % 26))}
                  {c >= 26 ? Math.floor(c / 26) : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, r) => (
              <tr key={r}>
                <th scope="row">{r + 1}</th>
                {Array.from({ length: colCount }, (_, c) => {
                  const oldVal = oldRows[r]?.[c] ?? "";
                  const newVal = newRows[r]?.[c] ?? "";
                  const isChanged = oldVal !== newVal;
                  return (
                    <td
                      key={c}
                      className={isChanged ? "cell-changed" : undefined}
                      title={isChanged ? `Was: ${oldVal}` : undefined}
                    >
                      {newVal}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Read-only sheet view for the selected XLSX section. */
function SheetView({ section }: { section: Section }) {
  const rows = useMemo(
    () => section.text.split("\n").map((r) => r.split("\t")),
    [section.text],
  );
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  return (
    <div className="table-responsive docs-sheet-view">
      <table className="table table-sm docs-sheet-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            {Array.from({ length: colCount }, (_, c) => (
              <th key={c} scope="col">
                {String.fromCharCode(65 + (c % 26))}
                {c >= 26 ? Math.floor(c / 26) : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              {Array.from({ length: colCount }, (_, c) => (
                <td key={c}>{r[c] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DocsStudio() {
  const [doc, setDoc] = useState<DocModel | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [changes, setChanges] = useState<DocChange[]>([]);
  const [sessionTokens, setSessionTokens] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [byokKeys, setByokKeys] = useState<ByokKeys>({});
  const [byokDraft, setByokDraft] = useState<ByokKeys>({});
  const [byokOpen, setByokOpen] = useState(false);
  const [webLlmEnabled, setWebLlmEnabled] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sidecarInputRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setIsDark(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const pushToast = useCallback((message: string, kind: Toast["kind"]) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, message, kind }]);
    window.setTimeout(
      () => setToasts((t) => t.filter((x) => x.id !== id)),
      5000,
    );
  }, []);

  // Load saved BYOK keys, the WebLLM opt-in, and restore the last
  // working document (IndexedDB).
  useEffect(() => {
    const keys = loadByokKeys();
    setByokKeys(keys);
    setByokDraft(keys);
    try {
      setWebLlmEnabled(
        window.localStorage.getItem(WEBLLM_OPT_IN_KEY) === "1",
      );
    } catch {
      // Ignore.
    }
    let cancelled = false;
    loadWork()
      .then((saved) => {
        if (cancelled || !saved) return;
        setDoc(saved.doc);
        setChanges(saved.changes);
        setSelectedId(saved.doc.sections[0]?.id ?? null);
        pushToast(`Restored your last document: ${saved.doc.name}.`, "info");
      })
      .catch(() => {
        // IndexedDB unavailable — the app still works, just without auto-save.
      });
    return () => {
      cancelled = true;
    };
  }, [pushToast]);

  // Auto-save the working document to IndexedDB (debounced, best-effort).
  // Never deletes when there is no document, so a restore in flight is safe.
  useEffect(() => {
    if (!doc) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveWork(doc, changes).catch(() => {
        // Auto-save is best-effort; the sidecar JSON is the explicit backup.
      });
    }, 500);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [doc, changes]);

  const selectedSection = useMemo(() => {
    if (!doc) return null;
    return (
      doc.sections.find((s) => s.id === selectedId) ?? doc.sections[0] ?? null
    );
  }, [doc, selectedId]);

  const pendingChanges = useMemo(
    () => changes.filter((c) => c.status === "pending"),
    [changes],
  );

  async function handleFile(file: File | undefined | null) {
    if (!file) return;
    setError(null);
    if (!detectKind(file.name)) {
      setError("Unsupported file type. Upload a PDF, DOCX, or XLSX file.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(
        `File is too large (${formatBytes(file.size)}). Maximum is 25 MB.`,
      );
      return;
    }
    setBusy(true);
    try {
      const parsed = await parseFile(file);
      setDoc(parsed);
      setSelectedId(parsed.sections[0]?.id ?? null);
      setChanges([]);
      setSessionTokens(0);
      setInstruction("");
      pushToast(
        `Loaded ${parsed.sections.length} section${parsed.sections.length === 1 ? "" : "s"} from ${file.name}.`,
        "success",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read that file.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePreview() {
    if (!doc || !selectedSection) return;
    const text = instruction.trim();
    if (!text) {
      setError("Describe the change you want first.");
      return;
    }
    if (selectedSection.text.length > MAX_SECTION_CHARS) {
      setError(
        `This section is too large (${selectedSection.text.length.toLocaleString()} characters, max ${MAX_SECTION_CHARS.toLocaleString()}). Split it into smaller sections first.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Full edit cascade, cheapest first. Layer 0: IndexedDB cache —
      // an identical edit on an unchanged section is never paid for
      // twice. Layer 1: on-device (Chrome Gemini Nano / WebLLM, 0
      // tokens). Layer 2: BYOK with the visitor's own key. Layers 3–9:
      // the server /api/edit route with the owner's keys. Any layer that
      // cannot run is skipped silently; if every layer fails the
      // document stays unchanged.
      const preferredModel = hasAnyByokKey(byokKeys)
        ? (firstByokModelId(byokKeys) ?? "gemini-gemma-27b")
        : "gemini-gemma-27b";
      const cacheKey = hashEditKey(selectedSection.text, text, preferredModel);
      const cached = await getCachedEdit(cacheKey).catch(() => null);
      let data: {
        text: string;
        model: string;
        modelLabel: string;
        estimatedInputTokens: number;
        estimatedOutputTokens: number;
      };
      let via: DocChange["via"];
      let fromCache = false;
      if (cached) {
        data = {
          text: cached.text,
          model: cached.model,
          modelLabel: cached.modelLabel,
          estimatedInputTokens: 0,
          estimatedOutputTokens: 0,
        };
        via = "cache";
        fromCache = true;
      } else {
        const onDevice = await tryOnDeviceEdit(
          selectedSection.text,
          text,
          doc.kind,
        );
        if (onDevice) {
          data = onDevice;
          via = "on-device";
        } else if (hasAnyByokKey(byokKeys)) {
          data = await editWithByok(
            selectedSection.text,
            text,
            doc.kind,
            byokKeys,
          );
          via = "byok";
        } else {
          const res = await fetch("/api/edit", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sectionText: selectedSection.text,
              instruction: text,
              docKind: doc.kind,
            }),
          });
          const parsed = (await res.json().catch(() => ({}))) as {
            error?: string;
            text?: string;
            model?: string;
            modelLabel?: string;
            estimatedInputTokens?: number;
            estimatedOutputTokens?: number;
          };
          if (!res.ok || typeof parsed.text !== "string") {
            throw new Error(
              typeof parsed.error === "string"
                ? parsed.error
                : `Edit failed (HTTP ${res.status}).`,
            );
          }
          data = {
            text: parsed.text,
            model: parsed.model ?? "unknown",
            modelLabel: parsed.modelLabel ?? parsed.model ?? "unknown",
            estimatedInputTokens: parsed.estimatedInputTokens ?? 0,
            estimatedOutputTokens: parsed.estimatedOutputTokens ?? 0,
          };
          via = "server";
        }
        // Store a successful fresh edit so the same edit is free next time.
        await setCachedEdit({
          key: cacheKey,
          text: data.text,
          model: data.model,
          modelLabel: data.modelLabel,
          estimatedInputTokens: data.estimatedInputTokens ?? 0,
          estimatedOutputTokens: data.estimatedOutputTokens ?? 0,
        }).catch(() => undefined);
      }
      const tokens =
        (data.estimatedInputTokens ?? 0) + (data.estimatedOutputTokens ?? 0);
      const change: DocChange = {
        id: crypto.randomUUID(),
        sectionId: selectedSection.id,
        sectionTitle: selectedSection.title,
        instruction: text,
        oldText: selectedSection.text,
        newText: data.text,
        model: data.model ?? "unknown",
        modelLabel: data.modelLabel ?? data.model ?? "unknown",
        tokensUsed: tokens,
        via,
        cached: fromCache,
        status: "pending",
        createdAt: Date.now(),
      };
      setChanges((prev) => [change, ...prev]);
      setSessionTokens((t) => t + tokens);
      setInstruction("");
      if (fromCache) {
        pushToast("Reused a cached edit — 0 tokens this time.", "success");
      } else if (via === "on-device") {
        pushToast(
          "Edited on your device — 0 tokens, nothing left the browser.",
          "success",
        );
      } else if (data.text === selectedSection.text) {
        pushToast(
          "The model returned the section unchanged — nothing to preview.",
          "info",
        );
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Edit failed. Your document is unchanged.",
      );
    } finally {
      setBusy(false);
    }
  }

  function acceptChange(id: string) {
    const change = changes.find((c) => c.id === id);
    if (!change) return;
    setChanges((prev) =>
      prev.map((c) => (c.id === id ? { ...c, status: "accepted" } : c)),
    );
    setDoc((d) =>
      d
        ? {
            ...d,
            sections: d.sections.map((s) =>
              s.id === change.sectionId ? { ...s, text: change.newText } : s,
            ),
          }
        : d,
    );
    pushToast(`Change accepted in “${change.sectionTitle}”.`, "success");
  }

  function rejectChange(id: string) {
    setChanges((prev) =>
      prev.map((c) => (c.id === id ? { ...c, status: "rejected" } : c)),
    );
  }

  async function download(format: "docx" | "pdf" | "xlsx") {
    if (!doc) return;
    setBusy(true);
    setError(null);
    try {
      if (format === "docx") await buildDocxFile(doc);
      else if (format === "pdf") await buildPdfFile(doc);
      else await buildXlsxFile(doc);
      pushToast("Download started.", "success");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not build the file.",
      );
    } finally {
      setBusy(false);
    }
  }

  function saveSidecar() {
    if (!doc) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            app: "fusionai-docs",
            version: 1,
            savedAt: new Date().toISOString(),
            doc,
            changes,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.name.replace(/\.[^.]+$/, "")}-fusionai-docs.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    pushToast("Working document saved as a sidecar file.", "success");
  }

  async function loadSidecar(file: File | undefined | null) {
    if (!file) return;
    setError(null);
    try {
      const raw = JSON.parse(await file.text()) as {
        app?: string;
        doc?: DocModel;
        changes?: DocChange[];
      };
      if (raw.app !== "fusionai-docs" || !raw.doc || !Array.isArray(raw.doc.sections)) {
        throw new Error("Not a FusionAI Docs sidecar file.");
      }
      setDoc(raw.doc);
      setChanges(Array.isArray(raw.changes) ? raw.changes : []);
      setSelectedId(raw.doc.sections[0]?.id ?? null);
      setSessionTokens(0);
      setInstruction("");
      pushToast("Working document restored.", "success");
    } catch {
      setError("Could not load that sidecar file.");
    }
  }

  function saveByok() {
    saveByokKeys(byokDraft);
    const keys = loadByokKeys();
    setByokKeys(keys);
    pushToast(
      hasAnyByokKey(keys)
        ? "Your key is saved in this browser only. Edits will now use your own free quota."
        : "No key saved.",
      hasAnyByokKey(keys) ? "success" : "info",
    );
  }

  function clearByok() {
    clearByokKeys();
    setByokKeys({});
    setByokDraft({});
    pushToast("Your saved keys were removed from this browser.", "info");
  }

  function newDocument() {
    setDoc(null);
    setSelectedId(null);
    setChanges([]);
    setSessionTokens(0);
    setInstruction("");
    setError(null);
    void clearWork().catch(() => undefined);
  }

  const acceptedCount = changes.filter((c) => c.status === "accepted").length;

  // ---- Steps carousel: one step at a time (CFA dashboard pattern) ----
  // Steps: 0 Upload, 1 Edit, 2 Changes, 3 Download. Buttons, dots,
  // touch swipe (mobile) and arrow keys (desktop) all move between them.
  const STEP_LABELS = ["Upload", "Edit", "Changes", "Download"];
  const [stepIdx, setStepIdx] = useState(0);
  const stepTouchXRef = useRef<number | null>(null);
  const nextStep = () =>
    setStepIdx((i) => Math.min(i + 1, STEP_LABELS.length - 1));
  const prevStep = () => setStepIdx((i) => Math.max(i - 1, 0));
  function onStepTouchStart(e: React.TouchEvent) {
    stepTouchXRef.current = e.touches[0].clientX;
  }
  function onStepTouchEnd(e: React.TouchEvent) {
    if (stepTouchXRef.current === null) return;
    const dx = e.changedTouches[0].clientX - stepTouchXRef.current;
    stepTouchXRef.current = null;
    if (Math.abs(dx) < 50) return;
    if (dx < 0) nextStep();
    else prevStep();
  }
  // ---- Pointer drag (mouse / trackpad): same swipe, without touch ----
  // Touch keeps its handlers above; pointer events also fire for touch,
  // so these only track mouse/pen to avoid double-advancing. Drags that
  // start on a button, link, input or other control are left alone so
  // those controls keep working. Once a drag moves, selection is cleared
  // and the panel gets .dragging (user-select: none) so dragging across
  // a card advances the step instead of highlighting its text.
  const dragRef = useRef<{ x: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  function onStepPointerDown(e: React.PointerEvent) {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (
      (e.target as HTMLElement).closest(
        "button, a, input, textarea, select, summary, [contenteditable]",
      )
    )
      return;
    dragRef.current = { x: e.clientX, moved: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture is best-effort; moves still arrive while over the panel.
    }
  }
  function onStepPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    if (Math.abs(e.clientX - d.x) >= 8 && !d.moved) {
      d.moved = true;
      setDragging(true);
      // Clear any selection the drag started before the threshold.
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Selection API unavailable — .dragging still blocks new selection.
      }
    }
  }
  function endStepPointerDrag(e: React.PointerEvent) {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    setDragging(false);
    const dx = e.clientX - d.x;
    if (Math.abs(dx) < 50) return;
    if (dx < 0) nextStep();
    else prevStep();
  }
  function cancelStepPointerDrag() {
    dragRef.current = null;
    setDragging(false);
  }
  function onStepKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      nextStep();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      prevStep();
    }
  }
  function goToUploadStep() {
    setStepIdx(0);
  }

  return (
    <div data-bs-theme={isDark ? "dark" : "light"} className="docs-studio">
      {/* Header: title + token meter + doc actions */}
      <div className="docs-toolbar">
        <div>
          <h2 className="docs-title">FusionAI Docs</h2>
          <p className="docs-subtitle">
            Upload a document, preview each AI edit before it is applied, then
            download the final file.
          </p>
        </div>
        <div className="docs-meter" aria-live="polite">
          <span className="docs-meter-label">Session tokens (est.)</span>
          <strong>~{sessionTokens.toLocaleString()}</strong>
          <span className="docs-meter-note">
            {acceptedCount} change{acceptedCount === 1 ? "" : "s"} accepted
          </span>
        </div>
      </div>

      <p className="docs-disclaimer">
        Only the section you edit is sent to the AI — preview before
        anything changes.
      </p>
      <details className="docs-how">
        <summary>How tokens stay low — Learn more</summary>
        <div className="docs-flow" aria-label="Edit cascade, cheapest first">
          <span className="docs-flow-chip">Cached · 0 tokens</span>
          <span className="docs-flow-arrow" aria-hidden="true">→</span>
          <span className="docs-flow-chip">On-device · 0 tokens</span>
          <span className="docs-flow-arrow" aria-hidden="true">→</span>
          <span className="docs-flow-chip">Your key</span>
          <span className="docs-flow-arrow" aria-hidden="true">→</span>
          <span className="docs-flow-chip">FusionAI server</span>
        </div>
        <ul className="docs-how-list">
          <li>Your file is read in this browser — nothing is uploaded.</li>
          <li>Only the edited section is sent (max ~4,000 tokens per edit).</li>
          <li>A 50-page document costs about the same as a 1-page edit.</li>
          <li>Preview is drawn locally; the final file is built in your browser.</li>
          <li>Export is a clean rebuild — headers, footers, images and complex tables are simplified.</li>
          <li>Your original file is never modified. Work auto-saves in this browser.</li>
          <li>PDF, DOCX or XLSX · max 25 MB.</li>
          <li>Scanned PDFs / unreadable files: optional Adobe / Gotenberg fallbacks (off unless configured).</li>
        </ul>
      </details>

      {error && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}

      {/* Advanced settings — BYOK + on-device, collapsed by default. */}
      <details className="docs-settings">
        <summary>
          Advanced settings — your own key, on-device editing
          {hasAnyByokKey(byokKeys) ? " · key saved" : ""}
        </summary>
        <div className="docs-settings-body">
          {/* Optional BYOK — visitor's own free key, browser only */}
          <section
            aria-label="Your own API key (optional)"
            className="docs-byok"
          >
            <button
              type="button"
              className="btn btn-link docs-byok-toggle"
              onClick={() => setByokOpen((o) => !o)}
              aria-expanded={byokOpen}
            >
              {byokOpen ? "▾" : "▸"} Use your own free API key (optional)
              {hasAnyByokKey(byokKeys) ? " — key saved" : ""}
            </button>
            {byokOpen && (
              <div className="docs-byok-body">
                <p className="text-muted">
                  Optional. Paste a free key from Gemini, Groq, or OpenRouter
                  and edits run on your own free quota, straight from your
                  browser to the provider — the key never touches our server
                  or the owner&rsquo;s keys. Stored only in this browser. Use
                  free-tier keys only; never paste a paid key with billing
                  attached.
                </p>
                {(["gemini", "groq", "openrouter"] as const).map((id) => (
                  <div className="mb-2" key={id}>
                    <label htmlFor={`byok-${id}`} className="form-label">
                      {id === "gemini"
                        ? "Gemini API key"
                        : id === "groq"
                          ? "Groq API key"
                          : "OpenRouter API key"}
                      {byokKeys[id] ? " — saved" : ""}
                    </label>
                    <input
                      id={`byok-${id}`}
                      type="password"
                      className="form-control"
                      autoComplete="off"
                      placeholder={
                        byokKeys[id]
                          ? "•••••••• (saved — paste a new key to replace it)"
                          : "Paste your free key here"
                      }
                      value={byokDraft[id] ?? ""}
                      onChange={(e) =>
                        setByokDraft((d) => ({ ...d, [id]: e.target.value }))
                      }
                    />
                  </div>
                ))}
                <div className="docs-actions">
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={saveByok}
                  >
                    Save key in this browser
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    onClick={clearByok}
                    disabled={
                      !hasAnyByokKey(byokKeys) && !hasAnyByokKey(byokDraft)
                    }
                  >
                    Remove saved keys
                  </button>
                </div>
                <p className="docs-hint">
                  {hasAnyByokKey(byokKeys)
                    ? "Edits now use your key (direct browser → provider). Without a key, edits use the FusionAI server instead."
                    : "No key saved — edits use the FusionAI server and the owner’s free quota."}
                </p>
              </div>
            )}
          </section>

          {/* On-device editing (WebLLM) — opt-in only: the first use downloads
              a small model (~335 MB) once, so it never starts unasked. */}
          <div className="form-check docs-ondevice">
            <input
              type="checkbox"
              className="form-check-input"
              id="docs-webllm"
              checked={webLlmEnabled}
              onChange={(e) => {
                const on = e.target.checked;
                setWebLlmEnabled(on);
                try {
                  window.localStorage.setItem(
                    WEBLLM_OPT_IN_KEY,
                    on ? "1" : "0",
                  );
                } catch {
                  // Ignore.
                }
              }}
            />
            <label className="form-check-label" htmlFor="docs-webllm">
              On-device editing (WebLLM)
            </label>
            <p className="docs-hint">
              Downloads a small model (~335 MB) once, then edits in your
              browser. Chrome Gemini Nano, when available, is used
              automatically.
            </p>
          </div>
        </div>
      </details>

      {/* Steps carousel — one step at a time, no long scroll */}
      <div className="card docs-carousel">
        <div className="d-flex justify-content-between align-items-center gap-2 flex-wrap">
          <h2 className="h5 mb-0">
            {STEP_LABELS[stepIdx]} — {stepIdx + 1} of {STEP_LABELS.length}
          </h2>
          <span className="small text-muted">Drag or swipe, or use Next →</span>
        </div>
        <div
          className={`docs-carousel-panel mt-3${dragging ? " dragging" : ""}`}
          onTouchStart={onStepTouchStart}
          onTouchEnd={onStepTouchEnd}
          onPointerDown={onStepPointerDown}
          onPointerMove={onStepPointerMove}
          onPointerUp={endStepPointerDrag}
          onPointerCancel={cancelStepPointerDrag}
          tabIndex={0}
          onKeyDown={onStepKeyDown}
          aria-roledescription="carousel"
          aria-label={`Docs steps — step ${stepIdx + 1} of ${STEP_LABELS.length}: ${STEP_LABELS[stepIdx]}`}
        >
          {stepIdx === 0 && (
            <section aria-label="Upload a document" className="docs-step">
        <div
          className={`docs-dropzone ${dragOver ? "drag-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void handleFile(e.dataTransfer.files[0]);
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
          }}
        >
          {doc ? (
            <p>
              <strong>{doc.name}</strong> · {doc.kind.toUpperCase()} ·{" "}
              {doc.sections.length} section
              {doc.sections.length === 1 ? "" : "s"} · click or drop a file to
              replace it
            </p>
          ) : (
            <p>
              Drop a PDF, DOCX, or XLSX here, or click to choose one (max 25
              MB).
            </p>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.xlsx"
          className="visually-hidden"
          onChange={(e) => {
            void handleFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <div className="docs-actions">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={saveSidecar}
            disabled={!doc || busy}
          >
            Save work (.json)
          </button>
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => sidecarInputRef.current?.click()}
            disabled={busy}
          >
            Load work (.json)
          </button>
          <input
            ref={sidecarInputRef}
            type="file"
            accept=".json,application/json"
            className="visually-hidden"
            onChange={(e) => {
              void loadSidecar(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={newDocument}
            disabled={!doc || busy}
          >
            New document
          </button>
        </div>
            </section>
          )}
          {stepIdx === 1 && (
            <section aria-label="Edit a section" className="docs-step">
              {doc && selectedSection ? (
            <div className="row g-3">
              <div className="col-md-4">
                <div className="list-group docs-sections" role="listbox" aria-label="Sections">
                  {doc.sections.map((s) => {
                    const hasPending = changes.some(
                      (c) => c.sectionId === s.id && c.status === "pending",
                    );
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="option"
                        aria-selected={s.id === selectedSection.id}
                        className={`list-group-item list-group-item-action ${s.id === selectedSection.id ? "active" : ""}`}
                        onClick={() => setSelectedId(s.id)}
                      >
                        <span className="docs-section-title">{s.title}</span>
                        <span className="docs-section-meta">
                          {s.text.length.toLocaleString()} chars · ~
                          {estimateTokens(s.text.length).toLocaleString()}{" "}
                          tokens (est.)
                          {hasPending ? " · pending change" : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="col-md-8">
                <h4 className="docs-selected-title">{selectedSection.title}</h4>
                {doc.kind === "xlsx" ? (
                  <SheetView section={selectedSection} />
                ) : (
                  <div className="docs-section-text">{selectedSection.text}</div>
                )}
                <label
                  htmlFor="docs-instruction"
                  className="form-label docs-instruction-label"
                >
                  What should change in this section?
                </label>
                <textarea
                  id="docs-instruction"
                  className="form-control"
                  rows={3}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder='e.g. "Change the payment terms to net 30 and add a 1.5% monthly late fee."'
                  disabled={busy}
                />
                <button
                  type="button"
                  className="btn btn-primary mt-2"
                  onClick={() => void handlePreview()}
                  disabled={busy || !instruction.trim()}
                >
                  {busy ? "Working…" : "Preview change"}
                </button>
                <p className="docs-hint">
                  Only this section (~
                  {estimateTokens(selectedSection.text.length).toLocaleString()}{" "}
                  tokens, est.) is sent to the AI. Nothing is applied until
                  you accept the preview below.
                </p>
              </div>
            </div>
              ) : (
                <div className="docs-step-guard">
                  <p className="text-muted">Upload a document first.</p>
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={goToUploadStep}
                  >
                    Go to Upload
                  </button>
                </div>
              )}
            </section>
          )}
          {stepIdx === 2 && (
            doc ? (
            <section aria-label="Pending changes" className="docs-step">
            <h3>
              Changes{" "}
              {pendingChanges.length > 0 && (
                <span className="badge text-bg-warning">
                  {pendingChanges.length} pending
                </span>
              )}
            </h3>
            {changes.length === 0 ? (
              <p className="text-muted">
                No changes yet. Pick a section, describe a change, and preview
                it — the diff will appear here for you to accept or reject.
              </p>
            ) : (
              <div className="docs-changes">
                {changes.map((c) => (
                  <article
                    key={c.id}
                    className={`card docs-change docs-change-${c.status}`}
                  >
                    <div className="card-body">
                      <div className="docs-change-head">
                        <strong>{c.sectionTitle}</strong>
                        <span className="badge text-bg-secondary">
                          {c.modelLabel}
                        </span>
                        {c.via === "byok" && (
                          <span className="badge text-bg-info">your key</span>
                        )}
                        {c.via === "cache" && (
                          <span className="badge text-bg-success">
                            cached · 0 tokens
                          </span>
                        )}
                        {c.via === "on-device" && (
                          <span className="badge text-bg-success">
                            on-device · 0 tokens
                          </span>
                        )}
                        <span className="text-muted">
                          ~{c.tokensUsed.toLocaleString()} tokens (est.)
                        </span>
                        <span
                          className={`badge ${
                            c.status === "pending"
                              ? "text-bg-warning"
                              : c.status === "accepted"
                                ? "text-bg-success"
                                : "text-bg-secondary"
                          }`}
                        >
                          {c.status}
                        </span>
                      </div>
                      <p className="docs-change-instruction">
                        “{c.instruction}”
                      </p>
                      {c.status === "pending" && (
                        <>
                          {doc.kind === "xlsx" ? (
                            <SheetDiffTable
                              oldText={c.oldText}
                              newText={c.newText}
                            />
                          ) : (
                            <DiffView oldText={c.oldText} newText={c.newText} />
                          )}
                          <div className="docs-change-actions">
                            <button
                              type="button"
                              className="btn btn-success btn-sm"
                              onClick={() => acceptChange(c.id)}
                            >
                              Accept change
                            </button>
                            <button
                              type="button"
                              className="btn btn-outline-danger btn-sm"
                              onClick={() => rejectChange(c.id)}
                            >
                              Reject
                            </button>
                          </div>
                        </>
                      )}
                      {c.status === "accepted" && (
                        <p className="text-muted mb-0">
                          Applied to the document.
                        </p>
                      )}
                      {c.status === "rejected" && (
                        <p className="text-muted mb-0">
                          Rejected — the section is unchanged.
                        </p>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
            </section>
            ) : (
              <div className="docs-step-guard">
                <p className="text-muted">Upload a document first.</p>
                <button
                  type="button"
                  className="btn btn-outline-primary btn-sm"
                  onClick={goToUploadStep}
                >
                  Go to Upload
                </button>
              </div>
            )
          )}
          {stepIdx === 3 && (
            doc ? (
            <section aria-label="Download the final file" className="docs-step">
            <p className="text-muted">
              The download is built in your browser from the sections with
              your accepted changes applied. Rejected changes never reach the
              file.
            </p>
            <div className="docs-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void download("docx")}
                disabled={busy}
              >
                Download DOCX
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void download("pdf")}
                disabled={busy}
              >
                Download PDF
              </button>
              {doc.kind === "xlsx" && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void download("xlsx")}
                  disabled={busy}
                >
                  Download XLSX
                </button>
              )}
            </div>
            </section>
            ) : (
              <div className="docs-step-guard">
                <p className="text-muted">Upload a document first.</p>
                <button
                  type="button"
                  className="btn btn-outline-primary btn-sm"
                  onClick={goToUploadStep}
                >
                  Go to Upload
                </button>
              </div>
            )
          )}
        </div>
        <div className="d-flex flex-wrap justify-content-between align-items-center mt-3 gap-2">
          <button
            type="button"
            className="btn btn-outline-primary"
            onClick={prevStep}
            disabled={stepIdx === 0}
            aria-label="Previous step"
          >
            ← Previous
          </button>
          <div className="d-flex gap-1 align-items-center" role="tablist" aria-label="Choose step">
            {STEP_LABELS.map((label, i) => (
              <button
                key={label}
                type="button"
                className={`docs-dot ${i === stepIdx ? "active" : ""}`}
                onClick={() => setStepIdx(i)}
                aria-label={`${label} — ${i + 1} of ${STEP_LABELS.length}`}
                aria-current={i === stepIdx ? "true" : undefined}
              />
            ))}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={nextStep}
            disabled={stepIdx >= STEP_LABELS.length - 1}
            aria-label="Next step"
          >
            Next →
          </button>
        </div>
      </div>

      {/* Toasts */}
      <div className="docs-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`alert alert-${t.kind === "error" ? "danger" : t.kind === "success" ? "success" : "info"} docs-toast`}
            role="status"
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
