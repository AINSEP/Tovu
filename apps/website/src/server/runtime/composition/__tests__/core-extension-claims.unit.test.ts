import assert from "node:assert/strict";
import test from "node:test";

import { TOVU_CORE_EXTENSION_CLAIMS } from "../core-extension-claims.js";

test("every permission core checks sits in a namespace a plugin may not take", () => {
  const reserved = new Set(TOVU_CORE_EXTENSION_CLAIMS.filter((claim) => claim.kind === "permission").map((claim) => claim.key));
  const corePermissions = [
    "assistant.confirm", "assistant.routines", "pages.edit_html", "publish_content.apply",
    "publish_content.read", "site-backup.push", "storage.manage",
  ];
  const unreserved = corePermissions.filter((permission) => !reserved.has(`${permission.split(".")[0]}.*`));
  assert.deepEqual(unreserved, []);
});
