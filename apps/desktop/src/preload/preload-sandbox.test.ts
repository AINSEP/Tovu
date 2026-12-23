/** The sites home window is sandboxed, so its built preload must be one CommonJS file whose only
 *  `require` is `electron`: a relative or `node:` require fails there and every bridge disappears. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { EMITTED_PRELOAD_PATH, evaluateEmittedPreload } from "./emitted-preload.test-support.ts";

test("the built sites home preload requires nothing but electron", () => {
  const text = fs.readFileSync(EMITTED_PRELOAD_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const required = [...text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);

  assert.deepEqual(new Set(required), new Set(["electron"]));
});

test("the built sites home preload exposes all four bridges under a sandbox-like require", () => {
  const exposed: string[] = [];
  const exposeInMainWorld = (name: string): void => { exposed.push(name); };

  evaluateEmittedPreload({ electron: { contextBridge: { exposeInMainWorld }, ipcRenderer: {}, webFrame: {}, webUtils: {} } });

  assert.deepEqual(exposed.sort(), ["tovuOwnerStore", "tovuRunner", "tovuTelemetry", "tovuVoice"]);
});
