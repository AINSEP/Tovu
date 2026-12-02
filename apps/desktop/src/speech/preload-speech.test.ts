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

import { IPC_CHANNEL_IS_AVAILABLE, IPC_CHANNEL_TRANSCRIBE } from "./speech-host-config.ts";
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

/** Every top-level `require(...)` call's argument, in source order — block comments are stripped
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
  assert.deepEqual(requiredSpecifiers(compiledText), ["electron"]);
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
interface PreloadPorts {
  invoke?: (input: { channel: string; args: unknown[] }) => Promise<unknown>;
  getPathForFile?: (input: { file: unknown }) => string;
}

function preloadAt({ pathname }: { pathname: string }, { invoke, getPathForFile }: PreloadPorts = {}) {
  const exposed: Record<string, any> = {};
  const invokes: unknown[][] = [];
  const files: unknown[] = [];
  const availability = { available: true };
  const transcription = { text: "hello", elapsedMs: 7 };
  const electron = {
    contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { exposed[key] = value; } },
    ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => {
      invokes.push([channel, ...args]);
      assert.ok([IPC_CHANNEL_IS_AVAILABLE, IPC_CHANNEL_TRANSCRIBE, IMPORT_HANDOFF_CHANNELS.request].includes(channel), `unexpected IPC channel: ${channel}`);
      if (invoke) return invoke({ channel, args });
      if (channel === IMPORT_HANDOFF_CHANNELS.request) return { opened: true };
      return channel === IPC_CHANNEL_IS_AVAILABLE ? availability : transcription;
    } },
    webUtils: { getPathForFile: (file: unknown) => {
      files.push(file);
      return getPathForFile ? getPathForFile({ file }) : "/tmp/dropped/file.txt";
    } },
  };
  const requireStub = (specifier: string) => {
    assert.equal(specifier, "electron");
    return electron;
  };
  const moduleExports = {};
  const context = { require: requireStub, exports: moduleExports, module: { exports: moduleExports }, window: { location: { pathname } } };
  vm.runInNewContext(compiledText, context, { filename: COMPILED_PATH });
  return { exposed, invokes, files, availability, transcription };
}

function exposedGlobalsAt(pathname: string): string[] {
  return Object.keys(preloadAt({ pathname }).exposed);
}

test("window.tovuFiles and window.tovuImport are exposed on the admin surface — /admin and every path under /admin/", () => {
  for (const pathname of ["/admin", "/admin/", "/admin/posts/42"]) {
    assert.deepEqual(exposedGlobalsAt(pathname), ["tovuVoice", "tovuFiles", "tovuImport"], `at ${pathname}`);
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
  const f = preloadAt({ pathname: "/admin" });
  assert.equal(await f.exposed.tovuVoice.isAvailable(), f.availability);
  const samples = new Float32Array([0.1, -0.2]);
  assert.equal(await f.exposed.tovuVoice.transcribe({ samples, sampleRate: 16000 }), f.transcription);
  assert.deepEqual(f.invokes, [[IPC_CHANNEL_IS_AVAILABLE], [IPC_CHANNEL_TRANSCRIBE, samples, 16000]]);
  const transcriptionInvoke = f.invokes[1];
  assert.ok(transcriptionInvoke);
  assert.equal(transcriptionInvoke[1], samples);
});

test("compiled admin file bridge delegates to webUtils and returns the resolved path", () => {
  for (const pathname of ["/admin", "/admin/", "/admin/posts/42"]) {
    const f = preloadAt({ pathname });
    const file = { name: "file.txt" };
    assert.equal(f.exposed.tovuFiles.getPathForFile(file), "/tmp/dropped/file.txt");
    assert.deepEqual(f.files, [file]);
    assert.equal(f.files[0], file);
  }
});

// The web admin's hand-off to the desktop Import tab (owner, 2026-11-10): the admin-only bridge
// invokes the contract's request channel with a fresh object holding only the address.
test("compiled admin import bridge asks main to open the Import tab, forwarding only a string address", async () => {
  const f = preloadAt({ pathname: "/admin/import-export" });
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

test("compiled renderer capabilities expose only their documented operations", () => {
  const { exposed } = preloadAt({ pathname: "/admin" });
  assert.deepEqual(Object.keys(exposed), ["tovuVoice", "tovuFiles", "tovuImport"]);
  assert.deepEqual(Object.keys(exposed.tovuVoice), ["isAvailable", "transcribe"]);
  assert.deepEqual(Object.keys(exposed.tovuFiles), ["getPathForFile"]);
  assert.deepEqual(Object.keys(exposed.tovuImport), ["open"]);
});

test("compiled voice availability preserves an unavailable reason and probes again on the next call", async () => {
  const unavailable = { available: false, reason: "microphone-permission-denied" };
  const available = { available: true };
  let attempts = 0;
  const f = preloadAt({ pathname: "/about" }, { invoke: async ({ channel, args }) => {
    assert.equal(channel, "tovu:speech:isAvailable");
    assert.deepEqual(args, []);
    attempts += 1;
    return attempts === 1 ? unavailable : available;
  } });
  assert.equal(await f.exposed.tovuVoice.isAvailable(), unavailable);
  assert.equal(await f.exposed.tovuVoice.isAvailable(), available);
  assert.deepEqual(f.invokes, [["tovu:speech:isAvailable"], ["tovu:speech:isAvailable"]]);
});

test("compiled voice availability propagates an IPC rejection and permits another probe", async () => {
  const failure = new Error("speech availability IPC disconnected");
  const recovered = { available: true };
  let attempts = 0;
  const f = preloadAt({ pathname: "/admin" }, { invoke: async ({ channel, args }) => {
    assert.equal(channel, "tovu:speech:isAvailable");
    assert.deepEqual(args, []);
    attempts += 1;
    if (attempts === 1) throw failure;
    return recovered;
  } });
  await assert.rejects(f.exposed.tovuVoice.isAvailable(), { name: "Error", message: "speech availability IPC disconnected" });
  assert.equal(await f.exposed.tovuVoice.isAvailable(), recovered);
  assert.deepEqual(f.invokes, [["tovu:speech:isAvailable"], ["tovu:speech:isAvailable"]]);
});

test("compiled transcription propagates a host failure and forwards the next recording without reusing samples", async () => {
  const failedSamples = new Float32Array([0.75, -0.5]);
  const nextSamples = new Float32Array([-0.125, 0.25, 0.5]);
  const failure = new Error("native speech recognizer unavailable");
  const recovered = { text: "second recording", elapsedMs: 19 };
  const f = preloadAt({ pathname: "/admin" }, { invoke: async ({ channel, args }) => {
    assert.equal(channel, "tovu:speech:transcribe");
    if (args[0] === failedSamples) {
      assert.deepEqual(args, [failedSamples, 48000]);
      throw failure;
    }
    assert.deepEqual(args, [nextSamples, 44100]);
    assert.equal(args[0], nextSamples);
    return recovered;
  } });
  await assert.rejects(f.exposed.tovuVoice.transcribe({ samples: failedSamples, sampleRate: 48000 }), {
    name: "Error", message: "native speech recognizer unavailable",
  });
  assert.equal(await f.exposed.tovuVoice.transcribe({ samples: nextSamples, sampleRate: 44100 }, {}), recovered);
  assert.deepEqual(f.invokes, [
    ["tovu:speech:transcribe", failedSamples, 48000],
    ["tovu:speech:transcribe", nextSamples, 44100],
  ]);
});

test("compiled admin file bridge propagates a webUtils error and resolves a subsequent file", () => {
  const rejectedFile = { name: "not-a-native-file.txt" };
  const nextFile = { name: "next-folder" };
  const f = preloadAt({ pathname: "/admin/media" }, { getPathForFile: ({ file }) => {
    if (file === rejectedFile) throw new TypeError("file must be a native File");
    assert.equal(file, nextFile);
    return "/Users/owner/Documents/next-folder";
  } });
  assert.throws(() => f.exposed.tovuFiles.getPathForFile(rejectedFile), {
    name: "TypeError", message: "file must be a native File",
  });
  assert.equal(f.exposed.tovuFiles.getPathForFile(nextFile), "/Users/owner/Documents/next-folder");
  assert.equal(f.files.length, 2);
  assert.equal(f.files[0], rejectedFile);
  assert.equal(f.files[1], nextFile);
  assert.deepEqual(f.invokes, []);
});

test("compiled admin import bridge strips non-string addresses and preserves strings verbatim in fresh payloads", async () => {
  const cases: { address: unknown; expected: Record<string, unknown> }[] = [
    { address: undefined, expected: {} },
    { address: null, expected: {} },
    { address: false, expected: {} },
    { address: 0, expected: {} },
    { address: [], expected: {} },
    { address: { toString: () => "https://coerced.example" }, expected: {} },
    { address: "", expected: { address: "" } },
    { address: "  ", expected: { address: "  " } },
    { address: " https://example.com/path?q=1#part ", expected: { address: " https://example.com/path?q=1#part " } },
  ];
  for (const { address, expected } of cases) {
    const f = preloadAt({ pathname: "/admin/import-export" });
    const input = Object.freeze({ address, extra: "must not cross IPC" });
    assert.deepEqual(await f.exposed.tovuImport.open(input), { opened: true });
    assert.equal(f.invokes.length, 1);
    const call = f.invokes[0];
    assert.equal(call?.length, 2);
    assert.equal(call?.[0], "tovu:import:open");
    const payload = call?.[1] as Record<string, unknown>;
    assert.notEqual(payload, input);
    // Compare keys before JSON normalization so an extra undefined property cannot disappear.
    assert.deepEqual(Object.keys(payload), Object.keys(expected));
    assert.deepEqual(JSON.parse(JSON.stringify(payload)), expected);
    assert.equal(input.address, address);
    assert.equal(input.extra, "must not cross IPC");
  }
});

test("compiled admin import bridge propagates a rejected handoff and preserves the next host refusal", async () => {
  const failure = new Error("import sender refused");
  const refused = { opened: false };
  let attempts = 0;
  const f = preloadAt({ pathname: "/admin" }, { invoke: async ({ channel, args }) => {
    assert.equal(channel, "tovu:import:open");
    assert.equal(args.length, 1);
    attempts += 1;
    if (attempts === 1) throw failure;
    return refused;
  } });
  await assert.rejects(f.exposed.tovuImport.open({ address: "https://first.example" }), {
    name: "Error", message: "import sender refused",
  });
  assert.equal(await f.exposed.tovuImport.open({ address: "https://second.example" }), refused);
  assert.deepEqual(JSON.parse(JSON.stringify(f.invokes)), [
    ["tovu:import:open", { address: "https://first.example" }],
    ["tovu:import:open", { address: "https://second.example" }],
  ]);
});
