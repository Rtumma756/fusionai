#!/usr/bin/env node
/**
 * FusionAI live smoke check — run after every deploy.
 *
 *   node scripts/smoke-live.mjs [url]
 *
 * Dependency-free (global fetch). Checks only what a public fetch can
 * prove: homepage 200 + both modes named, Genie token route configured.
 * It does NOT prove real voice, model answers, or Docs edits — those
 * need the user's phone (see QUALITY-BAR.md).
 *
 * Exit code 0 = all checks passed, 1 = any check failed.
 */
const LIVE = process.argv[2] ?? "https://ai-fiesta-prototype.vercel.app";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const home = await fetch(LIVE, { redirect: "follow" });
check("homepage returns 200", home.status === 200, `HTTP ${home.status}`);
const html = await home.text();
check("homepage names FusionAI", html.includes("FusionAI"));
check("homepage offers Chat mode", /Chat/.test(html));
check("homepage offers Docs mode", /Docs/.test(html));
check("homepage links Launch app to /app", html.includes('href="/app"'));

const app = await fetch(`${LIVE}/app`, { redirect: "follow" });
check("app page returns 200", app.status === 200, `HTTP ${app.status}`);

try {
  const token = await fetch(`${LIVE}/api/genie-live-token`);
  const body = await token.json();
  check(
    "genie-live-token route responds (configured=true on live)",
    token.ok && body.configured === true,
    `HTTP ${token.status}, ${JSON.stringify(body)}`,
  );
} catch (e) {
  check("genie-live-token route responds", false, String(e));
}

console.log(failures === 0 ? "\nSMOKE OK" : `\nSMOKE FAILED (${failures} check(s))`);
process.exit(failures === 0 ? 0 : 1);
