/**
 * Exercise the bundled CommonJS preload that Electron actually loads. npm test builds preloads first:
 * Jini must be inlined, and the restricted sandbox must require only Electron at runtime.
 * The VM retains the admin-only file capability and positional speech wire assertions.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { IMPORT_HANDOFF_CHANNELS } from "../contracts/import-handoff.ts";

// Electron's sandbox neither strips TypeScript nor accepts ESM, so the deployed CommonJS text
// is the security boundary. Its restricted require cannot resolve relative imports; bundled
// package code must leave only Electron as a runtime dependency.
// Bridge isolation rationale: Jini/packages/desktop-host/src/speech/speech-bridge.ts.
// Plain Node resolves require("electron") to a path string rather than the bridge API. The VM
// uses a recording stub to exercise host capability exposure and channel forwarding instead.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DESKTOP_ROOT = path.join(__dirname, "..", "..");
const SOURCE_PATH = path.join(__dirname, "preload-speech.cts");
const PRELOAD_TSCONFIG_PATH = path.join(DESKTOP_ROOT, "tsconfig.preload.json");
/** Where `main.ts`'s `SPEECH_PRELOAD_PATH` points (`main-speech-wiring.test.ts` asserts that half). */
const COMPILED_PATH = path.join(DESKTOP_ROOT, "dist", "speech", "preload-speech.cjs");

/** `tsconfig.preload.json`, parsed the way `tsc -p` parses it. Throws if the file is unreadable or
 *  malformed, so a broken config fails every test here loudly rather than compiling with defaults. */
function parsePreloadTsconfig(): ts.ParsedCommandLine {
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(PRELOAD_TSCONFIG_PATH, {}, host);
  assert.ok(parsed, `could not parse ${PRELOAD_TSCONFIG_PATH}`);
  return parsed;
}

const preloadTsconfig = parsePreloadTsconfig();
const compiledText = fs.readFileSync(COMPILED_PATH, "utf8");

/** Every static `require(...)` call's argument, in source order — block comments are stripped
 *  first so a doc comment merely MENTIONING a `require(...)` call (as the preload's own header does,
 *  to explain why one is forbidden) is never mistaken for an actual one. */
function requiredSpecifiers(text: string): string[] {
  const withoutBlockComments = text.replace(/\/\*[\s\S]*?\*\//g, "");
  // Group 1 is not optional, so every match carries it.
  return [...withoutBlockComments.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1] as string);
}

// REGRESSION: fails if the deployed speech bundle predates its source.
test("the preload config includes speech source and the deployed bundle is fresh", () => {
  assert.ok(preloadTsconfig.fileNames.includes(SOURCE_PATH), "tsconfig.preload.json must include src/speech/preload-speech.cts");
  const outputs = ts.getOutputFileNames(preloadTsconfig, SOURCE_PATH, false);
  assert.ok(outputs.includes(COMPILED_PATH), `expected ${COMPILED_PATH} among ${outputs.join(", ")}`);
  assert.ok(fs.statSync(COMPILED_PATH).mtimeMs >= fs.statSync(SOURCE_PATH).mtimeMs, "build:preload must produce fresh bundled output before these tests run");
});

test("the compiled preload requires nothing but \"electron\" — a sandboxed preload's require resolves no relative specifier", () => {
  // Jini's bundled preload entry and Tovu's preload can each require Electron.
  assert.deepEqual(new Set(requiredSpecifiers(compiledText)), new Set(["electron"]));
});

/** Runs the compiled preload in a `vm` context whose `require("electron")` is a recording stub and
 *  whose `window.location.pathname` is `pathname`, returning every global it exposes to the page, in
 *  order. This checks capability exposure and the bridged calls without a real Electron process.
 *
 *  `exports` and `module` are supplied because the compiled CommonJS writes
 *  `Object.defineProperty(exports, "__esModule", …)`, and Electron's sandboxed loader supplies them
 *  too: its `runPreloadScript` (`lib/sandboxed_renderer/preload.ts`, read out of the installed
 *  Electron 43.6.0 framework's `sandbox_bundle`) compiles every preload as a function of
 *  `require, process, exports, module, …` and calls it with a fresh `{}` and `{ exports }`. Any
 *  OTHER free identifier the compiled output grows still throws here, as it would there. */
function preloadAt(pathname: string) {
  const exposed: Record<string, any> = {};
  const invokes: unknown[][] = [];
  const sent: unknown[][] = [];
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const files: unknown[] = [];
  const availability = { available: true };
  const transcription = { text: "hello", elapsedMs: 7 };
  const electron = {
    contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { exposed[key] = value; } },
    ipcRenderer: { on: (channel: string, listener: (...args: unknown[]) => void) => { listeners.set(channel, listener); },
      sendToHost: (...args: unknown[]) => { sent.push(args); }, invoke: async (channel: string, ...args: unknown[]) => {
      invokes.push([channel, ...args]);
      if (channel === IMPORT_HANDOFF_CHANNELS.request) return { opened: true };
      return channel === "tovu:speech:isAvailable" ? availability : transcription;
    } },
    webUtils: { getPathForFile: (file: unknown) => { files.push(file); return "/tmp/dropped/file.txt"; } },
  };
  const requireStub = (specifier: string) => {
    assert.equal(specifier, "electron");
    return electron;
  };
  const moduleExports = {};
  const context = { require: requireStub, exports: moduleExports, module: { exports: moduleExports }, window: { location: { pathname } }, process: { isMainFrame: true } };
  vm.runInNewContext(compiledText, context, { filename: COMPILED_PATH });
  return { exposed, invokes, files, availability, transcription, sent, listeners };
}

function exposedGlobalsAt(pathname: string): string[] {
  return Object.keys(preloadAt(pathname).exposed);
}

test("window.tovuFiles and window.tovuImport are exposed on the admin surface — /admin and every path under /admin/", () => {
  for (const pathname of ["/admin", "/admin/", "/admin/posts/42"]) {
    assert.deepEqual(new Set(exposedGlobalsAt(pathname)), new Set(["tovuVoice", "tovuFiles", "tovuImport", "tovuGuestRecovery"]), `at ${pathname}`);
  }
});

test("window.tovuFiles and window.tovuImport are NOT exposed to same-origin public pages, previews, or look-alike paths", () => {
  // Every one of these loads with this same preload: `createWindow`'s same-origin `allow` popups and
  // in-window navigation, and a `<webview>` guest confined only to its origin, all reach them.
  for (const pathname of ["/", "/about", "/blog/hello-world", "/theme-assets/site.css", "/administrator", "/admin-old/"]) {
    assert.deepEqual(exposedGlobalsAt(pathname), ["tovuVoice"], `at ${pathname}`);
  }
});


// PARITY: the object-shaped renderer request preserves positional IPC payloads and results.
test("compiled voice bridge forwards the channels, sample object and sample rate and returns IPC results", async () => {
  const f = preloadAt("/admin");
  assert.equal(await f.exposed.tovuVoice.isAvailable(), f.availability);
  const samples = new Float32Array([0.1, -0.2]);
  assert.equal(await f.exposed.tovuVoice.transcribe({ samples, sampleRate: 16000 }), f.transcription);
  assert.deepEqual(f.invokes, [["tovu:speech:isAvailable"], ["tovu:speech:transcribe", samples, 16000]]);
  const transcriptionInvoke = f.invokes[1];
  assert.ok(transcriptionInvoke);
  assert.equal(transcriptionInvoke[1], samples);
});

test("compiled admin file bridge delegates to webUtils and returns the resolved path", () => {
  for (const pathname of ["/admin", "/admin/", "/admin/posts/42"]) {
    const f = preloadAt(pathname);
    const file = { name: "file.txt" };
    assert.equal(f.exposed.tovuFiles.getPathForFile(file), "/tmp/dropped/file.txt");
    assert.deepEqual(f.files, [file]);
    assert.equal(f.files[0], file);
  }
});

// The web admin's hand-off to the desktop Import tab (owner, 2026-11-10): the admin-only bridge
// invokes the contract's request channel with a fresh object holding only the address.
test("compiled admin import bridge asks main to open the Import tab, forwarding only a string address", async () => {
  const f = preloadAt("/admin/import-export");
  assert.deepEqual(Object.keys(f.exposed.tovuImport), ["open"]);
  assert.deepEqual(await f.exposed.tovuImport.open({ address: "https://example.com", extra: "dropped" }), { opened: true });
  assert.deepEqual(await f.exposed.tovuImport.open({ address: 42 }), { opened: true });
  assert.deepEqual(await f.exposed.tovuImport.open(), { opened: true });
  // The payloads are built inside the preload's vm context, whose Object.prototype is not this
  // file's, so strict deepEqual rejects them; JSON copies them into this realm (values unchanged).
  assert.deepEqual(JSON.parse(JSON.stringify(f.invokes)), [
    [IMPORT_HANDOFF_CHANNELS.request, { address: "https://example.com" }],
    [IMPORT_HANDOFF_CHANNELS.request, {}],
    [IMPORT_HANDOFF_CHANNELS.request, {}],
  ]);
});

test("the sandboxed admin preload sends only a valid reference on the host's current navigation", () => {
  const f = preloadAt("/admin/");
  const errorId = "ERR-0000-0000-0000-0001";
  const navigation = "00000000-0000-4000-8000-000000000001";
  f.exposed.tovuGuestRecovery.report({ code: "ADMIN_RENDER_FAILED", errorId, message: "PRIVATE_CONSOLE" });
  assert.deepEqual(f.sent, []);
  f.listeners.get("tovu:guest-recovery:scope")!({}, navigation);
  assert.equal(JSON.stringify(f.sent), JSON.stringify([["tovu:guest-recovery:failure", { code: "ADMIN_RENDER_FAILED", errorId, navigation }]]));
  f.exposed.tovuGuestRecovery.report({ code: "ADMIN_RENDER_FAILED", errorId: "PRIVATE" });
  assert.equal(f.sent.length, 1);
  assert.equal(preloadAt("/").exposed.tovuGuestRecovery, undefined);
});
