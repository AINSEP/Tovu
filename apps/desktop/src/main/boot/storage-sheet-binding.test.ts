/** The exact sites-home sender boundary used by embedded chat. */
import assert from "node:assert/strict";
import test from "node:test";
import { isSitesHomeMainFrame } from "./storage-sheet-binding.ts";

const SHELL = "file:///app/dist/renderer/index.html";

test("guest frame cannot call Storage IPC: only the exact sites-home window URL is allowed", () => {
  const sender = (url: string, type = "window", destroyed = false) => ({ getURL: () => url, getType: () => type, isDestroyed: () => destroyed });
  assert.equal(isSitesHomeMainFrame({ sender: sender(SHELL), shellUrl: SHELL }), true);
  assert.equal(isSitesHomeMainFrame({ sender: sender(`${SHELL}?x`), shellUrl: SHELL }), false, "not a prefix");
  assert.equal(isSitesHomeMainFrame({ sender: sender(`${SHELL}#storage`), shellUrl: SHELL }), false, "not a prefix");
  assert.equal(isSitesHomeMainFrame({ sender: sender(SHELL.slice(0, -5)), shellUrl: SHELL }), false);
  assert.equal(isSitesHomeMainFrame({ sender: sender(SHELL, "webview"), shellUrl: SHELL }), false, "a guest is never the sites home");
  assert.equal(isSitesHomeMainFrame({ sender: sender(SHELL, "window", true), shellUrl: SHELL }), false);
});
