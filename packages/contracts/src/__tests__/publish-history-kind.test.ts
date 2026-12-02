import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PUBLISH_PEER_HISTORY_KIND } from "../publish-history-kind.js";

test("peer history keeps its persisted kind and all host bindings share its definition", () => {
  assert.equal(PUBLISH_PEER_HISTORY_KIND, "tovu-peer");
  const consumers = [
    "features/publish-content/peer-transport-binding.ts",
    "platform/db/repos/publish-history-repo.ts",
    "server/runtime/composition/memory-deps/route-deps/publish-export.ts",
    "server/inbound/admin-http/routes/system/publish-site.ts",
  ];
  for (const file of consumers) {
    const source = readFileSync(new URL(`../../../../apps/website/src/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /["']tovu-peer["']/, file);
    assert.match(source, /import \{[^}]*PUBLISH_PEER_HISTORY_KIND[^}]*\} from ["']@tovu\/contracts\/publish-history-kind["']/, file);
  }
});
