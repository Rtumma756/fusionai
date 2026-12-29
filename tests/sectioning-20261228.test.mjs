// splitIntoSections cap invariant (2026-12-28): no section may exceed
// MAX_SECTION_CHARS — that cap is what edit calls rely on. Pure function.
// Run: npm run test:sectioning
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoSections, MAX_SECTION_CHARS } from "../lib/docs/sectioning.ts";

const allWithinCap = (sections) =>
  sections.every((s) => s.text.length <= MAX_SECTION_CHARS);

test("long words: 1500-word chunking must not exceed the char cap", () => {
  const text = Array(1500).fill("x".repeat(20)).join(" "); // 31,499 chars
  const sections = splitIntoSections(text, "Doc");
  assert.ok(sections.length > 1);
  assert.ok(allWithinCap(sections), sections.map((s) => s.text.length).join(","));
  // No content lost (whitespace-normalised)
  assert.equal(sections.map((s) => s.text).join(" ").replace(/\s+/g, " "), text);
});

test("single oversize word is hard-split within cap, content preserved", () => {
  const text = "y".repeat(40000);
  const sections = splitIntoSections(text, "Doc");
  assert.ok(allWithinCap(sections));
  assert.equal(sections.map((s) => s.text).join(""), text);
});

test("ordinary prose over cap splits on word boundaries within cap", () => {
  const text = Array(6000).fill("word").join(" ");
  const sections = splitIntoSections(text, "Doc");
  assert.ok(allWithinCap(sections));
  assert.equal(sections.map((s) => s.text).join(" "), text);
});

test("numbered + all-caps headings still split into titled sections", () => {
  const text = [
    "1. Introduction", "Opening body text.", "",
    "2. Scope", "Scope body text.", "",
    "APPENDIX NOTES", "Appendix body text.",
  ].join("\n");
  const sections = splitIntoSections(text, "Doc");
  assert.deepEqual(sections.map((s) => s.title),
    ["1. Introduction", "2. Scope", "APPENDIX NOTES"]);
});

test("empty / whitespace-only input returns one labelled empty section", () => {
  assert.deepEqual(splitIntoSections("   ", "Doc"), [{ title: "Doc", text: "" }]);
});

test("CRLF input and heading-only document do not crash or lose label", () => {
  const sections = splitIntoSections("1. Only Heading\r\n", "Doc");
  assert.equal(sections.length, 1);
  assert.ok(allWithinCap(sections));
});
