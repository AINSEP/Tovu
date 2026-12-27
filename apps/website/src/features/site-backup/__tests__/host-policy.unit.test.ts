import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("backup policy receives its sanitizer without importing the server composition", () => {
  const source = readFileSync(new URL("../host-policy.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from\s+["'][^"']*server\/runtime\/composition\//);
});

test("an absent request sanitizer cannot return an unfiltered snapshot", async () => {
  const { TOVU_SITE_BACKUP_POLICY } = await import("../host-policy.js");
  await assert.rejects(TOVU_SITE_BACKUP_POLICY.siteBackupSanitize({ snapshot: Buffer.alloc(0) }), /sanitizer is required/);
});
