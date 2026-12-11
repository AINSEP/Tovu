/** The packaged archive must carry voice's Swift source, or macOS dictation can never compile its helper. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { packagedSpeechHelperFailures } from "./packaged-speech-asset.ts";

/** An extracted app.asar stand-in: the main entry plus an optional copy of the voice package. */
function extractedApp(t: { after: (fn: () => void) => void }, { voice, swift }: { voice: boolean; swift: boolean }): string {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-packaged-speech-asset-"));
  t.after(() => fs.rmSync(appRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(appRoot, "src", "main"), { recursive: true });
  fs.writeFileSync(path.join(appRoot, "src", "main", "index.ts"), "");
  if (!voice) return appRoot;
  const voiceRoot = path.join(appRoot, "node_modules", "@jini-ai", "voice");
  fs.mkdirSync(path.join(voiceRoot, "dist", "macos"), { recursive: true });
  fs.writeFileSync(path.join(voiceRoot, "package.json"), JSON.stringify({
    name: "@jini-ai/voice", exports: { "./macos/speech-helper.swift": "./dist/macos/speech-helper.swift" },
  }));
  if (swift) fs.writeFileSync(path.join(voiceRoot, "dist", "macos", "speech-helper.swift"), "// helper\n");
  return appRoot;
}

test("an archive carrying voice's published Swift helper passes", (t) => {
  assert.deepEqual(packagedSpeechHelperFailures({ appRoot: extractedApp(t, { voice: true, swift: true }) }), []);
});

// REGRESSION: fails if a packaging filter drops the .swift asset while voice's JavaScript still ships.
test("an archive whose voice package lacks the Swift helper is reported", (t) => {
  const failures = packagedSpeechHelperFailures({ appRoot: extractedApp(t, { voice: true, swift: false }) });
  assert.equal(failures.length, 1);
  assert.match(failures[0]!, /^speech-helper: @jini-ai\/voice\/macos\/speech-helper\.swift is missing from app\.asar/);
});

test("an archive without the voice package is reported", (t) => {
  const failures = packagedSpeechHelperFailures({ appRoot: extractedApp(t, { voice: false, swift: false }) });
  assert.equal(failures.length, 1);
  assert.match(failures[0]!, /^speech-helper: @jini-ai\/voice\/macos\/speech-helper\.swift is missing from app\.asar/);
});

test("the installed voice package exports the Swift helper this check resolves", () => {
  // The checkout itself is the unpackaged app root, so this pins the export name against the real package.
  assert.deepEqual(packagedSpeechHelperFailures({ appRoot: path.resolve(import.meta.dirname, "..", "..") }), []);
});
