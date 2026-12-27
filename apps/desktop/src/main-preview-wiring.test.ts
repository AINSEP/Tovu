/**
 * @file The card-preview bindings that live only in the Electron entry (`src/main/index.ts`, formerly
 * `main.ts`), plus the boot discovery's preview-hygiene ordering.
 *
 * The entry imports "electron" at module scope, so it cannot load under node --test. The capture,
 * the scheduler's target, the list poll's requests and the boot sweep are tested through the real
 * module in `src/main/boot/site-preview.test.ts`; that both site opens schedule a capture right after
 * publishing into `openSites` is tested in `src/main/windows/site-window.test.ts` and
 * `src/main/boot/site-backend.test.ts`. Check the entry's wiring using source text, then use the real
 * preview store to verify that its three operations stay in the current profile. Isolated runs must
 * keep their previews separate from the operator's profile.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDesktopSiteDiscovery } from "./site-discovery.ts";
import { bindPreviewStore, writePreview } from "./site-preview-store.ts";
import { readMainWiring } from "./test-support/main-source.test-support.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const source = readMainWiring("main/boot/project-deps-wiring.ts");

test("the sites-home deps object carries the three preview operations, bound to this launch's userData", t => {
  // `buildProjectDeps` since the whenReady split; the inline `const projectDeps = {` before it.
  const builder = source.indexOf("function buildProjectDeps(");
  const depsStart = builder === -1 ? source.indexOf("const projectDeps = {") : builder;
  assert.notEqual(depsStart, -1, "expected the sites-home deps object in the entry");
  // Up to the literal's own closing `};`, whatever its indentation.
  const rest = source.slice(depsStart);
  const end = rest.search(/\n\s*};\n/);
  const depsBlock = end === -1 ? rest : rest.slice(0, end);

  assert.match(depsBlock, /^\s*\.\.\.projectPreviewBindings\(wiring\),$/m);
  const previewBindings = source.match(/\nfunction projectPreviewBindings\([^)]*\) \{([\s\S]*?)\n\}/);
  assert.ok(previewBindings, "expected the preview store binding in the entry");
  assert.match(previewBindings[1]!, /\.\.\.bindPreviewStore\(\{ userDataDir: \(\) => app\.getPath\("userData"\) \}\)/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "preview-profile-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const isolatedProfile = path.join(directory, "isolated");
  const otherProfile = path.join(directory, "other");
  const siteDir = path.join(directory, "site");
  const isolatedBytes = Buffer.from("isolated preview");
  const otherBytes = Buffer.from("other preview");
  const isolatedVersion = writePreview({ userDataDir: isolatedProfile, siteDir, bytes: isolatedBytes });
  const otherVersion = writePreview({ userDataDir: otherProfile, siteDir, bytes: otherBytes });
  assert.notEqual(isolatedVersion, null);
  assert.notEqual(otherVersion, null);

  let activeProfile = otherProfile;
  const previewStore = bindPreviewStore({ userDataDir: () => activeProfile });
  assert.equal(previewStore.readPreviewVersion({ siteDir }), otherVersion);
  assert.equal(previewStore.readPreviewDataUrl({ id: siteDir }), `data:image/png;base64,${otherBytes.toString("base64")}`);

  activeProfile = isolatedProfile;
  assert.equal(previewStore.readPreviewVersion({ siteDir }), isolatedVersion);
  assert.equal(previewStore.readPreviewDataUrl({ id: siteDir }), `data:image/png;base64,${isolatedBytes.toString("base64")}`);
  previewStore.deletePreview({ id: siteDir });
  assert.equal(previewStore.readPreviewVersion({ siteDir }), null);
  assert.equal(previewStore.readPreviewDataUrl({ id: siteDir }), null);

  activeProfile = otherProfile;
  assert.equal(previewStore.readPreviewVersion({ siteDir }), otherVersion);
  assert.equal(previewStore.readPreviewDataUrl({ id: siteDir }), `data:image/png;base64,${otherBytes.toString("base64")}`);
});

test("boot discovery leaves the home window free and sweeps only after the scan settles", async () => {
  const effects: string[] = [];
  let finish!: () => void;
  const pending = startDesktopSiteDiscovery({ scan: () => new Promise<void>((resolve) => { finish = resolve; }),
    sweep: () => { effects.push('sweep'); }, report: () => assert.fail('successful scan must not report failure'),
  });
  effects.push('home-window-opened');
  assert.deepEqual(effects, ['home-window-opened']);
  finish(); await pending;
  assert.deepEqual(effects, ['home-window-opened', 'sweep']);
});

test("a failed boot scan reports the failure and still performs preview hygiene", async () => {
  const failure = new Error('unavailable volume'), effects: unknown[] = [];
  await startDesktopSiteDiscovery({ scan: async () => { throw failure; },
    report: ({ failure }) => { effects.push(failure); }, sweep: () => { effects.push('sweep'); },
  });
  assert.deepEqual(effects, [failure, 'sweep']);
});
