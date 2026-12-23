import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createRouteDeps } from "../../app.js";

test("in-memory route deps stay inside the throwaway site folder a test run names", (t) => {
  const siteDir = mkdtempSync(path.join(tmpdir(), "tovu-memory-site-"));
  const before = { site: process.env.TOVU_SITE_DIR, memory: process.env.TOVU_MEMORY_SITE_DIR };
  t.after(() => {
    for (const [key, value] of [["TOVU_SITE_DIR", before.site], ["TOVU_MEMORY_SITE_DIR", before.memory]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(siteDir, { recursive: true, force: true });
  });
  delete process.env.TOVU_SITE_DIR;
  process.env.TOVU_MEMORY_SITE_DIR = siteDir;

  const deps = createRouteDeps();

  assert.equal(deps.siteBinding?.dir, siteDir);
  assert.equal(deps.siteStoragePaths?.mediaUploadsDir, path.join(siteDir, "uploads"));
  assert.equal(deps.siteStoragePaths?.chatAttachmentsDir, path.join(siteDir, "uploads", "chat-attachments"));
  for (const dir of [deps.exportOutputRootDir, deps.publishOutputRootDir, deps.sourceControlExportRootDir]) {
    assert.ok(dir?.startsWith(siteDir + path.sep), `${dir} is outside ${siteDir}`);
  }
});
