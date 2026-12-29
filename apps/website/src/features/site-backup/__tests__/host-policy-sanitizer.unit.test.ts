import assert from "node:assert/strict";
import test from "node:test";
import { TOVU_SITE_BACKUP_POLICY } from "../host-policy.js";

test("the policy's own sanitizer refuses, so a request without one never ships a raw snapshot", async () => {
  await assert.rejects(TOVU_SITE_BACKUP_POLICY.siteBackupSanitize({ snapshot: Buffer.alloc(0) }), /siteBackupSanitize/);
});
