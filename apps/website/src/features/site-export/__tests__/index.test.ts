import assert from "node:assert/strict";
import test from "node:test";

import { buildRouteManifest, exportSite } from "../index.js";
import { buildRouteManifest as directBuildRouteManifest } from "../route-manifest.js";
import { exportSite as directExportSite } from "../site-exporter.js";

/**
 * @file Pins the public barrel used by composition and CLI callers. Its manifest and exporter
 * exports must be the same live bindings as the concrete modules, so a stale path or renamed
 * export cannot silently change that entrypoint. Failure inspection has a separate narrow module.
 */

test("index.ts re-exports the same function/class references as route-manifest.ts and site-exporter.ts, not copies", () => {
  assert.equal(buildRouteManifest, directBuildRouteManifest);
  assert.equal(exportSite, directExportSite);
});
