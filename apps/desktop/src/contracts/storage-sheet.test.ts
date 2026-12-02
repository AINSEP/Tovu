/** P11 ST-18a.T — the Storage sheet's fixed bridge forwards only named fields on named channels. */
import assert from "node:assert/strict";
import test from "node:test";
import { STORAGE_SHEET_CHANNELS, STORAGE_SHEET_ENABLED, createStorageSheetBridge } from "./storage-sheet.js";

test("the Storage sheet ships dark", () => {
  assert.equal(STORAGE_SHEET_ENABLED, false);
});

test("each bridge call goes to its own channel with only its named fields", async () => {
  const invokes: unknown[][] = [];
  const bridge = createStorageSheetBridge({ invoke: async (...args) => { invokes.push(args); return "reply"; } });
  assert.deepEqual(Object.keys(bridge), ["list", "preview", "act"], "no generic passthrough method");
  await bridge.list();
  await bridge.preview({ id: "i1", action: "remove-sign-in", path: "/etc", partition: "persist:x" } as never);
  await bridge.act({ confirmationId: "c1", confirmed: true, dir: "/etc" } as never);
  assert.deepEqual(invokes, [
    [STORAGE_SHEET_CHANNELS.list],
    [STORAGE_SHEET_CHANNELS.preview, { id: "i1", action: "remove-sign-in" }],
    [STORAGE_SHEET_CHANNELS.act, { confirmationId: "c1" }],
  ]);
});

test("explicit bridge options preserve list refusal and preview/action replies", async () => {
  const invokes: unknown[][] = [];
  const bridge = createStorageSheetBridge({ invoke: async (...args) => {
    invokes.push(args);
    switch (args[0]) {
      case "tovu:storage-sheet:list": return null;
      case "tovu:storage-sheet:preview":
        return { state: "ready", confirmationId: "confirm-7", action: "trash-folder", label: "Old site" };
      case "tovu:storage-sheet:act": return { state: "kept", reason: "in-use" };
      default: throw new Error(`Unexpected channel: ${args[0]}`);
    }
  } }, {});
  assert.equal(await bridge.list(), null);
  assert.deepEqual(await bridge.preview({ id: "folder-3", action: "trash-folder" }, {}), {
    state: "ready", confirmationId: "confirm-7", action: "trash-folder", label: "Old site",
  });
  assert.deepEqual(await bridge.act({ confirmationId: "confirm-7" }, {}), { state: "kept", reason: "in-use" });
  assert.deepEqual(invokes, [
    ["tovu:storage-sheet:list"],
    ["tovu:storage-sheet:preview", { id: "folder-3", action: "trash-folder" }],
    ["tovu:storage-sheet:act", { confirmationId: "confirm-7" }],
  ]);
});

test("every Storage bridge method propagates the invoke rejection without reporting success", async () => {
  const invokes: unknown[][] = [];
  const failure = new Error("Storage IPC unavailable");
  const bridge = createStorageSheetBridge({ invoke: async (...args) => {
    invokes.push(args);
    throw failure;
  } }, {});
  await assert.rejects(bridge.list(), (error: unknown) => error === failure);
  await assert.rejects(bridge.preview({ id: "site-9", action: "compact" }), (error: unknown) => error === failure);
  await assert.rejects(bridge.act({ confirmationId: "confirm-9" }), (error: unknown) => error === failure);
  assert.deepEqual(invokes, [
    ["tovu:storage-sheet:list"],
    ["tovu:storage-sheet:preview", { id: "site-9", action: "compact" }],
    ["tovu:storage-sheet:act", { confirmationId: "confirm-9" }],
  ]);
});
