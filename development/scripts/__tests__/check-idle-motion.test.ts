import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkIdleMotion, cssDeclarations, INFINITE_ANIMATION_ALLOWLIST } from "../check-idle-motion.js";

/**
 * @file `check-idle-motion.ts` — the idle-CPU static guard. The live tree must be clean, and each
 * rule must actually fire on a planted offender (a guard that passes on everything proves nothing).
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function plant(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "idle-motion-"));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

function planted(files: Record<string, string>) {
  const root = plant(files);
  try {
    return checkIdleMotion(root).filter((v) => v.rule !== "stale-allowlist");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the live tree has no idle-CPU offenders and no stale allowlist entries", () => {
  assert.deepEqual(checkIdleMotion(REPO_ROOT), []);
});

test("an absent allowed spinner produces its exact stale-allowlist violation", (t) => {
  const root = plant({});
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(checkIdleMotion(root).filter((v) => v.detail.endsWith("app.css::.jini-loading-spinner .icon-spin")), [{
    rule: "stale-allowlist", file: "apps/desktop/src/renderer/app.css", line: 0,
    detail: "INFINITE_ANIMATION_ALLOWLIST entry matches nothing: apps/desktop/src/renderer/app.css::.jini-loading-spinner .icon-spin",
  }]);
});

test("an allowed infinite spinner still requires reduced-motion support", () => {
  assert.deepEqual(planted({ "apps/desktop/src/renderer/app.css": ".jini-loading-spinner .icon-spin { animation: spin 1s infinite; }" }), [{
    rule: "reduced-motion", file: "apps/desktop/src/renderer/app.css", line: 1,
    detail: "has an infinite animation but no prefers-reduced-motion rule",
  }]);
});

test("an infinite CSS animation outside the allowlist fails, with its selector", () => {
  const found = planted({ "apps/admin/src/x.css": ".glow {\n  animation: pulse 1s infinite;\n}\n" });
  assert.deepEqual(
    found.map((v) => [v.rule, v.file, v.line]),
    [["infinite-animation", "apps/admin/src/x.css", 2]],
  );
});

test("a commented-out infinite animation and a finite one pass", () => {
  assert.deepEqual(planted({ "apps/admin/src/x.css": "/* animation: a 1s infinite; */\n.a { animation: a 1s linear 3; }\n" }), []);
});

test("an autoplaying or looping video in UI markup fails", () => {
  const found = planted({ "apps/admin/src/V.tsx": "export const V = () => <video src={s} autoPlay muted />;\nexport const W = () => <video src={s} loop />;\n" });
  assert.deepEqual(found.map((v) => v.rule), ["media-autoplay", "media-autoplay"]);
});

test("turning off Electron background throttling in the main-process entry fails, reported once", () => {
  const found = planted({ "apps/desktop/src/main/index.ts": "new BrowserWindow({ webPreferences: { backgroundThrottling: false } });\n" });
  assert.deepEqual(found.map((v) => [v.rule, v.file]), [["background-throttling", "apps/desktop/src/main/index.ts"]]);
});

test("a bare setInterval in UI code fails; one in a comment does not", () => {
  const found = planted({
    "apps/site-chat/src/poll.ts": "// setInterval(tick, 1000)\nexport const t = setInterval(() => {}, 1000);\n",
  });
  assert.deepEqual(found.map((v) => [v.rule, v.line]), [["bare-interval", 2]]);
});

test("a Tailwind infinite animation class fails", () => {
  assert.deepEqual(planted({ "apps/admin/src/S.tsx": 'export const S = () => <span className="animate-spin" />;\n' }).map((v) => v.rule), ["infinite-animation"]);
});

test("markup reports every active animation and media offender at its original line after comments", () => {
  assert.deepEqual(planted({ "apps/site-chat/src/preview.html": [
    '<!-- ordinary markup -->',
    '/* <video autoplay> animate-pulse */',
    '<audio loop src="sample.ogg"></audio>',
    '<span class="animate-spin animate-bounce"></span>',
  ].join("\n") }), [
    { rule: "media-autoplay", file: "apps/site-chat/src/preview.html", line: 3, detail: '<audio loop' },
    { rule: "infinite-animation", file: "apps/site-chat/src/preview.html", line: 4, detail: "animate-spin" },
    { rule: "infinite-animation", file: "apps/site-chat/src/preview.html", line: 4, detail: "animate-bounce" },
  ]);
});

test("generated releases, dependencies, tests and non-source files do not trigger idle-motion findings", () => {
  const offender = "setInterval(tick, 1); backgroundThrottling: false";
  assert.deepEqual(planted({
    "apps/desktop/src/release-next/offender.ts": offender,
    "apps/admin/src/node_modules/offender.ts": offender,
    "apps/admin/src/__tests__/offender.ts": offender,
    "apps/site-chat/src/example.spec.ts": offender,
    "apps/site-chat/src/notes.txt": offender,
    "apps/site-chat/src/quiet.ts": "export const idle = true;",
  }), []);
});

test("a markup allowlist entry admits only its named animation and is not reported stale", t => {
  const key = "apps/site-chat/src/Allowed.tsx::animate-spin";
  assert.equal(Object.hasOwn(INFINITE_ANIMATION_ALLOWLIST, key), false);
  INFINITE_ANIMATION_ALLOWLIST[key] = "rendered only while the fixture operation is busy";
  t.after(() => { delete INFINITE_ANIMATION_ALLOWLIST[key]; });
  const root = plant({ "apps/site-chat/src/Allowed.tsx": '<span className="animate-spin animate-pulse" />' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const found = checkIdleMotion(root);
  assert.deepEqual(found.filter(v => v.file === "apps/site-chat/src/Allowed.tsx"), [
    { rule: "infinite-animation", file: "apps/site-chat/src/Allowed.tsx", line: 1, detail: "animate-pulse" },
  ]);
});

test("cssDeclarations keeps the innermost selector across @media blocks", () => {
  const found = cssDeclarations("@media (min-width: 1px) { .a .b { color: red; animation: x 1s infinite } }");
  assert.deepEqual(found.map((d) => [d.selector, d.declaration]), [
    [".a .b", "color: red"],
    [".a .b", "animation: x 1s infinite"],
  ]);
});
