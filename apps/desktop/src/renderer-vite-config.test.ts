/**
 * @file The renderer's Vite dev server must be allowed to serve the packages the renderer imports.
 * `server.fs.allow` replaces Vite's default workspace root, and since apps/desktop became a root npm
 * workspace (2026-11-29) `@jini-ai/chat` is hoisted to the ROOT node_modules, outside apps/desktop:
 * an allow list of apps/desktop alone would 403 every `/@fs/` request into it during `npm run dev`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import config from "../vite.config.mts";

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("the renderer dev server may serve @jini-ai/chat from wherever npm installed it", (t) => {
  const entry = createRequire(path.join(DESKTOP_DIR, "package.json")).resolve("@jini-ai/chat/react");
  const marker = `${path.sep}node_modules${path.sep}@jini-ai${path.sep}chat${path.sep}`;
  // A linked Jini checkout resolves to its own real path, outside any install; not this rule's case.
  if (!entry.includes(marker)) {
    t.skip("@jini-ai/chat is linked to a Jini checkout");
    return;
  }
  const installed = entry.slice(0, entry.indexOf(marker) + marker.length);
  const allow = config.server?.fs?.allow ?? [];
  assert.ok(allow.some((dir) => installed.startsWith(fs.realpathSync(dir) + path.sep)), `${installed} is outside ${allow.join(", ")}`);
});
