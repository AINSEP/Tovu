import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { ALL_CHAT_DELETE_TOOLS } from "../permanent-delete-tool-gate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";
import { KNOWN_GAPS } from "./fixtures/tool-search-known-gaps.js";

/**
 * @file Regression guard for the 2026-10-01 tool-search eval
 * (`ADS-memory/.local-artifacts/tool-gaps/search-eval/REPORT.md`): 127 operator requests, raw text
 * as the query (the worst case — in production the model rewrites the query first), run against the
 * real catalog built the way both boot paths build it. The fixture is that eval's `requests.json`,
 * unchanged.
 *
 * The cutoff is the report's HIT line: an expected tool in the top 3, which is the shortlist
 * `admin-command-surface.ts` tells the model to inspect. Before that batch's keyword additions this was
 * 81 of 105 scoreable requests; after, 100. Requests with an empty `expect` are the report's
 * NO-TOOL cases (no tool does it) and are not scored.
 * Rows md-04, md-05 and md-11 (resize, crop, convert) differ from the report: `image_transform` was
 * added after it, so they are scored now. So are po-06 (scheduling is a post-write field), md-06
 * (`media_view_image`), dp-08 (the DNS tools) and pl-14 (the plugin installers), which each gained
 * a tool after the report called them NO-TOOL.
 *
 * This set shaped the keywords, so it is in-sample: it proves the additions stay in place, not
 * that they generalize. The blind number is `development/evals/tool-search-heldout-v2.eval.ts`.
 */

interface OperatorRequest {
  readonly id: string;
  readonly area: string;
  readonly query: string;
  readonly expect: readonly string[];
  readonly whenAllowed?: readonly string[];
}

const RETIRED_SAVES = new Set(["custom_credential_create", "custom_credential_set_token", "media_propose_provider_credential", "source_control_propose_credential", "deployment_propose_custom_provider_credential", "agent_plugin_set_access_token"]);
const REQUESTS: readonly OperatorRequest[] = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "fixtures", "tool-search-operator-requests.json"), "utf8"),
).map((c: OperatorRequest) => ({ ...c, expect: c.expect.map(id => RETIRED_SAVES.has(id) ? "credential_save" : id) }));

const SEARCH_LIMIT = 20;
const TOP_N = 3;

async function buildCatalog() {
  const { registry, catalog } = await realToolCatalog();
  const descriptors = registry.list({});
  // Search folds a superseded tool into the tool that replaced it, so a hit carries the new id.
  const replacedBy = new Map(descriptors.flatMap((d) => (d.metadata?.search?.aliases ?? []).map((alias) => [alias, d.id] as const)));
  return { catalog, ids: new Set(descriptors.map((d) => d.id)), listedAs: (id: string) => replacedBy.get(id) ?? id };
}

test("the fixture names only tools that exist, and every known gap is a scored request", async () => {
  const { ids } = await buildCatalog();
  const unknown = REQUESTS.flatMap((r) => r.expect.filter((id) => !ids.has(id)).map((id) => `${r.id}: ${id}`));
  assert.deepEqual(unknown, []);
  const scored = new Set(REQUESTS.filter((r) => r.expect.length > 0).map((r) => r.id));
  assert.deepEqual([...KNOWN_GAPS.keys()].filter((id) => !scored.has(id)), []);
});

test("every operator request with a tool finds it in the top 3 of search_tools", async () => {
  const { catalog, listedAs } = await buildCatalog();
  const misses = REQUESTS.filter((r) => r.expect.length > 0 && !KNOWN_GAPS.has(r.id)).flatMap((r) => {
    const hits = catalog.search({ query: r.query }, { limit: SEARCH_LIMIT }).map((hit) => hit.id);
    const ranks = r.expect.map((id) => hits.indexOf(listedAs(id))).filter((i) => i >= 0);
    const best = ranks.length > 0 ? Math.min(...ranks) + 1 : null;
    return best !== null && best <= TOP_N
      ? []
      : [`${r.id} "${r.query}" -> ${r.expect.join("|")} rank ${best ?? "MISS"} (top: ${hits.slice(0, 3).join(", ")})`];
  });
  assert.deepEqual(misses, []);
});


test("operator permanent-delete requests are hidden OFF and discoverable only with the owner grant", async () => {
  const off = await realToolCatalog();
  const on = await realToolCatalog({}, { permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS });
  const requests = REQUESTS.filter(request => request.whenAllowed?.length);
  assert.deepEqual(requests.flatMap(request => request.whenAllowed!).sort(), [...ALL_CHAT_DELETE_TOOLS.allowedToolIds].sort());
  for (const request of requests) {
    const offHits = off.catalog.search({ query: request.query }, { limit: SEARCH_LIMIT }).map(hit => hit.id);
    const onHits = on.catalog.search({ query: request.query }, { limit: SEARCH_LIMIT }).map(hit => hit.id);
    for (const id of request.whenAllowed!) {
      assert.equal(offHits.includes(id), false, `${request.id}: disabled tool was discovered`);
      assert.equal(off.catalog.describe({ id }), null);
      assert.ok(onHits.includes(id), `${request.id}: checked tool missing from search`);
      assert.ok(on.catalog.describe({ id }));
    }
  }
});
