import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ValidationError } from "#src/platform/site-dir/errors";
import { createSiteRouteDeps } from "../deps.js";
import type { CreateSiteRouteDepsOverrides } from "../site-deps/overrides.js";

/** SEC-003-04 / CR-R10: reject malformed JS callers before storage, providers or callbacks. */
const INVALID_OVERRIDES = [
  { db: null, workspaceId: "ws" },
  { store: null, workspaceId: "ws" },
  { db: null, store: {}, workspaceId: "ws" },
  { db: {}, store: null, workspaceId: "ws" },
  { db: {}, workspaceId: "" },
  { store: {}, workspaceId: " \t\r\n" },
  { db: {}, workspaceId: null },
  { store: {}, workspaceId: 42 },
  { workspaceId: "ws" },
];

for (const [index, input] of INVALID_OVERRIDES.entries()) {
  test(`SEC-003-04: invalid override case ${index + 1} refuses before composition effects`, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-override-validation-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dbPath = path.join(root, "unopened", "content.db");
    const effects: string[] = [];
    const overrides: Partial<CreateSiteRouteDepsOverrides> = JSON.parse(JSON.stringify(input));
    Object.assign(overrides, {
      sqliteOpen: () => { effects.push("sqlite"); throw new Error("fixture must not open SQLite"); },
      bootProviderPlugins: async () => { effects.push("providers"); throw new Error("fixture must not boot providers"); },
      openProjectStore: async () => { effects.push("project"); throw new Error("fixture must not open project store"); },
      onStoreOpened: () => { effects.push("opened"); },
    });
    await assert.rejects(createSiteRouteDeps({}, { dbPath, overrides }), ValidationError);
    assert.deepEqual(effects, []);
    assert.deepEqual(fs.readdirSync(root), [], "validation must precede directory creation and database hydration");
  });
}
