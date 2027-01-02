import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";
import { siteScopeKey } from "./desktop-agent-service.ts";
import { sitePartition } from "./desktop-auth.ts";
import { siteDigest } from "./site-preview-store.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

test("the keys of saved sign-ins and previews never change for a given folder", { skip: process.platform === "win32" }, () => {
  // A changed value would sign the owner out of every site and orphan every saved preview.
  const digest = "baca66f871570e7d0b1727428fb497ec";
  assert.equal(sitePartition({ siteDir: "/sites/example" }), `persist:tovu-site-${digest}`);
  assert.equal(siteDigest({ siteDir: "/sites/example" }), digest);
  assert.equal(siteScopeKey({ siteDir: "/sites/example" }), digest, "an absent folder has only its resolved spelling");
});

test("the assistant's scope key follows a symlink, and the saved-data keys do not", { skip: process.platform === "win32" }, () => {
  const root = fs.realpathSync(makeTempDir({ prefix: "tovu-folder-keys-" }));
  const real = path.join(root, "real"), link = path.join(root, "link");
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  assert.equal(siteScopeKey({ siteDir: link }), siteScopeKey({ siteDir: real }));
  assert.notEqual(siteDigest({ siteDir: link }), siteDigest({ siteDir: real }));
  assert.notEqual(sitePartition({ siteDir: link }), sitePartition({ siteDir: real }));
});
