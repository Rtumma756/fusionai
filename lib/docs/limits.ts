/**
 * Pure document limits — no heavy imports, no `import.meta`, safe to
 * import from anywhere including Node test runners. lib/docs/parse.ts
 * re-exports these so existing imports keep working.
 */

/** 25 MB upload cap for Docs files. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
