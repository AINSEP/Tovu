/**
 * @file Site-key plan (`ADS-memory/.local-artifacts/plan-site-key-2026-09-24.md`) §A3a: "no file
 * under `server/inbound/**` imports `site-key-ensure`" — `site-key-ensure.ts` is the one WRITER of
 * a site's key file (race-safe, but still a write with no single-instance lock; see that module's
 * own header). No route may import it — the two real boot entrypoints (`cli/commands/serve.ts`,
 * `src/index.ts`) call `ensureSiteKeyForBoot`, and the one route that runs it (site key
 * `generate`, 2026-09-29) receives `ensureSiteKeyForSite` from the composition root
 * (`server/runtime/composition/app.ts`), so it cannot write a key by any other rules. A route that read the
 * per-site key file's candidate list still may (`site-key-sources.ts`'s `resolveSiteKeyId`,
 * `siteKeySources`, `siteKeyFilePathFrom` — pure readers, a separate module by design for exactly
 * this reason) — only the writer is fenced off here.
 *
 * Modeled on `apps/website/src/features/__tests__/features-no-server-imports.boundary.test.ts`:
 * scan every production `.ts`/`.tsx` under `server/inbound/`, extract every import specifier
 * (`import`, `import type`, dynamic `import()`, and `require()`), and flag any that name
 * `site-key-ensure` — relative, or via the `#src/server/runtime/composition/site-key-write-bindings` subpath map.
 * `__tests__/` is excluded, same reasoning as the features boundary test: an integration test that
 * boots a real route against a controlled writer call is orthogonal to this production-layering
 * concern.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importSpecifiers } from "../../../__tests__/support/import-specifiers.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../../..");
const INBOUND_ROOT = path.join(REPO_ROOT, "apps", "website", "src", "server", "inbound");

const SKIP_DIR_NAMES = new Set(["node_modules", "dist", "build", "coverage", "__tests__"]);
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);

/** `site-key-ensure`, `site-key-ensure.js`, or `site-key-ensure.ts` as the specifier's final path
 *  segment — matches both a relative import and the `#src/...` subpath-map form without also
 *  matching an unrelated module that merely contains the substring (e.g. a hypothetical
 *  `site-key-ensure-utils`). */
const SITE_KEY_ENSURE_SPECIFIER = /(?:^|\/)(?:site-key-write-bindings|site-key-ensure)(?:\.(?:js|ts))?$|^@jini-ai\/platform\/secrets\/root-key\/(?:ensure|reconcile|files)$/;

function collectProductionFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectProductionFiles(full, out);
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
}

test("the boundary collector finds nested TS and TSX writers without scanning tests or generated files", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "site-key-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixtures = [
    ["reader.ts", 'import "./site-key-ensure-utils";'],
    ["nested/route.ts", 'import "../site-key-ensure.js";'],
    ["nested/view.tsx", 'export * from "@jini-ai/platform/secrets/root-key/ensure";'],
    ["nested/README.md", 'import "../site-key-ensure.js";'],
    ["nested/plain.js", 'import "../site-key-ensure.js";'],
    ["__tests__/fixture.ts", 'import "../site-key-ensure.js";'],
    ["node_modules/dependency.ts", 'import "../site-key-ensure.js";'],
    ["dist/generated.ts", 'import "../site-key-ensure.js";'],
    ["build/generated.ts", 'import "../site-key-ensure.js";'],
    ["coverage/generated.ts", 'import "../site-key-ensure.js";'],
  ] as const;
  for (const [relative, source] of fixtures) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  const files: string[] = [];
  collectProductionFiles(root, files);
  assert.deepEqual(files.map(file => path.relative(root, file)).sort(), [
    "nested/route.ts", "nested/view.tsx", "reader.ts",
  ]);
  // Positive control: the same collector and parser used by the real boundary must see violations.
  const offenders = files.flatMap(file => importSpecifiers({ source: fs.readFileSync(file, "utf8") }, { fileName: file })
    .filter(specifier => SITE_KEY_ENSURE_SPECIFIER.test(specifier))
    .map(specifier => ({ file: path.relative(root, file), specifier })));
  assert.deepEqual(offenders.sort((left, right) => left.file.localeCompare(right.file)), [
    { file: "nested/route.ts", specifier: "../site-key-ensure.js" },
    { file: "nested/view.tsx", specifier: "@jini-ai/platform/secrets/root-key/ensure" },
  ]);
});

test("no production file under server/inbound/ imports site-key-ensure (the one site-key writer)", () => {
  const files: string[] = [];
  collectProductionFiles(INBOUND_ROOT, files);
  assert.ok(
    files.length > 200,
    `sanity check: expected hundreds of production files under server/inbound/, found ${files.length} — ` +
      `a collector that silently walked nothing would make this test pass by scanning zero files`,
  );

  const offenders: string[] = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    for (const specifier of importSpecifiers({ source }, { fileName: file })) {
      if (SITE_KEY_ENSURE_SPECIFIER.test(specifier)) {
        offenders.push(`${path.relative(REPO_ROOT, file)} imports site-key-ensure: "${specifier}"`);
      }
    }
  }

  assert.deepEqual(
    offenders.sort(),
    [],
    `site-key plan §A3a: nothing under server/inbound/ may import site-key-ensure.ts, the one ` +
      `writer. Offending edges:\n  ${offenders.join("\n  ")}`,
  );
});


test("the boundary scanner sees every supported import syntax and ignores comments and ordinary strings", () => {
  const specifiers = importSpecifiers({ source: `
    import "#src/server/runtime/composition/site-key-write-bindings";
    import { ensure } from "./site-key-ensure.js";
    import type { Key } from "../site-key-ensure.ts";
    export { ensure } from "../../site-key-ensure";
    export * from "../../../site-key-ensure.js";
    const dynamic = import("../../../../site-key-ensure.ts");
    const cjs = require("../../../../../site-key-ensure");
    import legacy = require("../../../../../../site-key-ensure.js");
    import "@jini-ai/platform/secrets/root-key/ensure";
    import "@jini-ai/platform/secrets/root-key/reconcile";
    import "@jini-ai/platform/secrets/root-key/files";
    // import "ignored/site-key-ensure";
    const text = 'from "ignored/site-key-ensure"';
    import "./site-key-ensure-utils";
  ` }, { fileName: "fixture.tsx" });
  assert.deepEqual(specifiers.filter((specifier) => SITE_KEY_ENSURE_SPECIFIER.test(specifier)), [
    "#src/server/runtime/composition/site-key-write-bindings", "./site-key-ensure.js", "../site-key-ensure.ts", "../../site-key-ensure",
    "../../../site-key-ensure.js", "../../../../site-key-ensure.ts", "../../../../../site-key-ensure", "../../../../../../site-key-ensure.js",
    "@jini-ai/platform/secrets/root-key/ensure", "@jini-ai/platform/secrets/root-key/reconcile", "@jini-ai/platform/secrets/root-key/files",
  ]);
  assert.equal(specifiers.length, 12);
});
