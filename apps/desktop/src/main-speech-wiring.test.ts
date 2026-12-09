/**
 * Test the main entry's speech configuration without importing Electron. Window tests cover
 * installing the selected preload and navigation-policy tests cover the IPC sender check.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildDefaultTranscriptionPort } from "@jini-ai/voice/macos";

import { speechHostFor, speechPreloadPathFor } from "./main/speech-wiring.ts";
import { SPEECH_HOST } from "./speech/speech-host-config.ts";

test("unpackaged speech keeps the checkout host and helper cache", () => {
  assert.equal(speechHostFor({ isPackaged: false, userDataDir: "/unused" }), SPEECH_HOST);
});

test("packaged speech changes only the mac helper path to the versioned userData cache", () => {
  const userDataDir = path.join(tmpdir(), "Tovu User Data");
  const originalBinaryPath = SPEECH_HOST.mac.binaryPath;
  assert.deepEqual(speechHostFor({ isPackaged: true, userDataDir }), {
    ...SPEECH_HOST,
    mac: {
      ...SPEECH_HOST.mac,
      binaryPath: path.join(userDataDir, "speech", "jini-v1", "tovu-speech-helper"),
    },
  });
  assert.equal(SPEECH_HOST.mac.binaryPath, originalBinaryPath, "packaged setup must not mutate the dev host");
});

test("Jini stages the archived Swift helper next to the packaged binary under userData", async (t) => {
  const fixture = await mkdtemp(path.join(tmpdir(), "tovu-packaged-speech-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const userDataDir = path.join(fixture, "User Data");
  const sourcePath = path.join(fixture, "app.asar", "node_modules", "@jini-ai", "voice", "speech-helper.swift");
  const swift = "// Swift source fixture\n";
  // A directory stands in for Electron's readable archive path. Use a missing compiler so
  // Jini performs the real copy but never needs Swift or a recognizer on the test machine.
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, swift);
  const host = speechHostFor({ isPackaged: true, userDataDir });
  const expectedBinaryPath = path.join(userDataDir, "speech", "jini-v1", "tovu-speech-helper");
  assert.equal(host.mac.binaryPath, expectedBinaryPath, "keep any cache writes within this fixture");
  const port = buildDefaultTranscriptionPort(
    { platform: "darwin", host },
    { sourcePath, compilerPath: path.join(fixture, "no-swiftc") },
  );

  assert.deepEqual(await port.isAvailable(), { available: false, reason: host.mac.messages.compilerMissing });
  assert.equal(await readFile(`${expectedBinaryPath}.swift`, "utf8"), swift);
});

test("the speech preload resolves to the compiled sandboxed CommonJS file", () => {
  const desktopRoot = path.resolve("desktop");
  assert.equal(
    speechPreloadPathFor({ desktopRoot }),
    path.join(desktopRoot, "dist", "speech", "preload-speech.cjs"),
  );
});
