/**
 * Test the main entry's speech configuration without importing Electron. Window tests cover
 * installing the selected preload and navigation-policy tests cover the IPC sender check.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildDefaultTranscriptionPort } from "@jini-ai/voice/macos";

import { speechHostFor } from "./main/speech-wiring.ts";
import { SPEECH_HOST } from "./speech/speech-host-config.ts";
import { readMainSources } from "./test-support/main-source.test-support.ts";

const require = createRequire(import.meta.url);
const { version: installedVoiceVersion } = require(path.resolve(path.dirname(require.resolve("@jini-ai/voice")), "../package.json")) as { version: string };
const mainEntry = new URL("./main/index.ts", import.meta.url);

test("unpackaged speech keeps the checkout host and helper cache", () => {
  assert.equal(speechHostFor({ isPackaged: false, userDataDir: "/unused" }), SPEECH_HOST);
});

test("packaged speech changes only the mac helper path to the installed voice version's userData cache", () => {
  const userDataDir = path.join(tmpdir(), "Tovu User Data");
  const originalBinaryPath = SPEECH_HOST.mac.binaryPath;
  assert.deepEqual(speechHostFor({ isPackaged: true, userDataDir }), {
    ...SPEECH_HOST,
    mac: {
      ...SPEECH_HOST.mac,
      binaryPath: path.join(userDataDir, "speech", `jini-${installedVoiceVersion}`, "tovu-speech-helper"),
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
  const expectedBinaryPath = path.join(userDataDir, "speech", `jini-${installedVoiceVersion}`, "tovu-speech-helper");
  assert.equal(host.mac.binaryPath, expectedBinaryPath, "keep any cache writes within this fixture");
  const port = buildDefaultTranscriptionPort(
    { platform: "darwin", host },
    { sourcePath, compilerPath: path.join(fixture, "no-swiftc") },
  );

  // Voice 0.7.12+ keys the compiled helper by the Swift source's SHA-256: the effective binary, and so
  // the staged source beside it, sit one folder below the configured path.
  const sourceHash = createHash("sha256").update(swift).digest("hex");
  const stagedSource = path.join(path.dirname(expectedBinaryPath), sourceHash, "tovu-speech-helper.swift");

  assert.deepEqual(await port.isAvailable(), { available: false, reason: host.mac.messages.compilerMissing });
  assert.equal(await readFile(stagedSource, "utf8"), swift);
});

test("the main entry uses Electron's packaged host for the default transcription port", async () => {
  const source = readMainSources();
  assert.match(source, /const host = speechHostFor\(\{ isPackaged: app\.isPackaged, userDataDir: app\.getPath\("userData"\) \}\)/);
  assert.match(source, /buildDefaultTranscriptionPort\(\{ platform: process\.platform, host \}\)/);
});

test("createWindow installs the compiled sandboxed speech preload", async () => {
  const source = await readFile(mainEntry, "utf8");
  const createWindow = source.slice(source.indexOf("function createWindow("), source.indexOf("function openSitesHomeWindow("));
  assert.match(createWindow, /preloadPath: SPEECH_PRELOAD_PATH\b/);
  assert.match(source, /const SPEECH_PRELOAD_PATH = path\.join\(DESKTOP_ROOT, "dist", "speech", "preload-speech\.cjs"\)/);
});
