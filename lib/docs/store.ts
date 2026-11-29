/**
 * IndexedDB persistence for the working document.
 *
 * localStorage caps out around ~5 MB, which a large document can exceed.
 * IndexedDB gives the browser far more room, so documents up to the
 * 25 MB upload cap can be saved and reloaded locally. The document never
 * leaves the browser — this is a local cache only. The sidecar-JSON
 * download remains as an explicit, portable backup.
 */

import type { DocChange, DocModel } from "./types";

const DB_NAME = "fusionai-docs";
const STORE_NAME = "documents";
const CACHE_STORE_NAME = "editCache";
const DB_VERSION = 2;

export interface SavedWork {
  id: string; // always "current" in v1 — one working document
  doc: DocModel;
  changes: DocChange[];
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
        db.createObjectStore(CACHE_STORE_NAME, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open local storage."));
  });
}

function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
  storeName: string = STORE_NAME,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = run(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Local storage failed."));
        tx.oncomplete = () => db.close();
        tx.onerror = () => reject(tx.error ?? new Error("Local storage failed."));
      }),
  );
}

export async function saveWork(doc: DocModel, changes: DocChange[]): Promise<void> {
  await withStore("readwrite", (store) =>
    store.put({
      id: "current",
      doc,
      changes,
      savedAt: Date.now(),
    } satisfies SavedWork),
  );
}

export async function loadWork(): Promise<SavedWork | null> {
  const result = await withStore("readonly", (store) => store.get("current"));
  if (!result || typeof result !== "object") return null;
  const saved = result as SavedWork;
  if (!saved.doc || !Array.isArray(saved.doc.sections)) return null;
  return saved;
}

export async function clearWork(): Promise<void> {
  await withStore("readwrite", (store) => store.delete("current"));
}

/* ---------------- Edit-result cache ----------------
 * Keyed by section text + instruction + the model that would be tried
 * first, so an identical edit is never paid for twice. A cache hit costs
 * 0 tokens. The key includes the model because different models give
 * different outputs; the value records which model actually served it.
 * Cache entries are local to this browser — never shared across users.
 */

/** Small synchronous hash (cyrb53) — good enough for a cache key. */
export function hashEditKey(
  sectionText: string,
  instruction: string,
  modelId: string,
): string {
  const input = `${modelId}\n${instruction.trim()}\n${sectionText}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

export interface CachedEdit {
  key: string;
  text: string;
  model: string;
  modelLabel: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  cachedAt: number;
}

export async function getCachedEdit(
  key: string,
): Promise<CachedEdit | null> {
  const result = await withStore(
    "readonly",
    (store) => store.get(key),
    CACHE_STORE_NAME,
  );
  if (!result || typeof result !== "object") return null;
  const cached = result as CachedEdit;
  if (typeof cached.text !== "string") return null;
  return cached;
}

export async function setCachedEdit(
  value: Omit<CachedEdit, "cachedAt">,
): Promise<void> {
  await withStore(
    "readwrite",
    (store) => store.put({ ...value, cachedAt: Date.now() }),
    CACHE_STORE_NAME,
  );
}
