import assert from "node:assert/strict";
import test from "node:test";

import { createContributionRegistry } from "@jini-ai/core";
import { createAdminCommandSurface, type DerivedToolContributor, type ToolContributor } from "#src/assistant/index";
import { registerInstalledExtensionTools } from "#src/server/runtime/composition/installed-extension-tools";
import { installFirstPartyToolContributors } from "#src/server/runtime/composition/tool-catalog-manifest";

import { MIN_EXPECTED_TOOL_COUNT, fakeEvalRouteDeps } from "../../../../../../development/evals/tool-search-eval-registry.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/**
 * @file Proves `pages_write_region` is REACHABLE, not merely registered.
 *
 * `admin-command-surface.ts` publishes three meta-tools to the model — `search_tools`, `describe_tool`,
 * `execute_delegated_tool` — and nothing else. All 171 real tools are behind that search. A tool the
 * model cannot FIND is functionally a tool that does not exist (`tool-search-keywords.ts`'s own
 * header states this as the reason that file exists at all), so "the registration is wired" is not
 * the property that matters here; "an operator's phrasing ranks it first" is.
 *
 * ## Why this drives the real surface rather than a hand-seeded catalog
 *
 * `media-import-search-discoverability.test.ts` — the house precedent — seeds three real sibling
 * catalogs plus four distractors and ranks through `buildToolCatalogQuery`. That is right for
 * proving a tool beats its siblings. It is not sufficient here, because the competitor this tool has
 * to beat is not a sibling: it is `pages_write_html`, which for a year has been the ONLY answer to
 * every page question and therefore the tool the model has every reason to reach for. Beating it in
 * a seven-tool fixture would prove nothing. So this composes the real
 * `createAdminCommandSurface(Object.assign(..., { reporter: testToolReporter() }))` — the same function `server/modules/assistant-byok.ts` composes at
 * boot — over the full installed catalog, and calls `executeTool` exactly as a BYOK turn does.
 * `MIN_EXPECTED_TOOL_COUNT` is asserted first because a catalog that silently built without its
 * contributed domains would score every query against nine tools and pass this file trivially (see
 * `tool-search-eval-registry.ts`'s header for the audit where nine suites had exactly that bug).
 *
 * `fakeEvalRouteDeps` is imported from `development/evals/` rather than re-rolled: it is the
 * permissive, database-free `RouteDeps` every tool-search suite in the repo already shares, and its
 * own doc offers it as a convenience export. A local copy is one more place the composition root's
 * required fields can drift out from under a test.
 *
 * ## What this file does NOT claim
 *
 * It does not prove a live model chooses the tool — that is end-to-end verification through the
 * admin chat, which is deliberately not attempted here. And it does not execute the tool through
 * `execute_delegated_tool`: this surface is built over `fakeEvalRouteDeps`, which has no page store,
 * so an execution here would test the fake. Behavior is certified against real stores in
 * `tool-registrations.write-region.test.ts`.
 */

const PRINCIPAL = { id: "admin-1", kind: "user" } as never;
const RUN = { id: "run-discovery" } as never;

interface SearchHit {
  id: string;
  score: number;
}

function surface() {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  return createAdminCommandSurface(Object.assign(fakeEvalRouteDeps() as never, { reporter: testToolReporter() }), { contributions, registerInstalledExtensions: registerInstalledExtensionTools });
}

async function rankedIds(query: string): Promise<SearchHit[]> {
  const result = await surface().executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "search_tools", input: { query, limit: 5 } } });
  const payload = result as { content: string; isError?: boolean };
  assert.ok(!payload.isError, `search_tools returned an error for "${query}": ${payload.content}`);
  return (JSON.parse(payload.content) as SearchHit[]);
}

test("the surface under test is the real, fully-installed catalog — not a nine-tool skeleton that would pass every ranking assertion for free", () => {
  const size = surface().registry.list({}).length;
  assert.ok(
    size >= MIN_EXPECTED_TOOL_COUNT,
    `expected the full installed catalog (>= ${MIN_EXPECTED_TOOL_COUNT} tools); got ${size} — installFirstPartyToolContributors() did not take effect`
  );
});

/**
 * Each of these is an operator asking for a one-section edit, and each must outrank
 * `pages_write_html` — landing on the full rewriter IS the defect this tool exists to close, since
 * that is a ~42KB re-emission with every other section of the page at risk.
 */
const ONE_SECTION_PHRASINGS = [
  "edit one section of a page without rewriting it",
  "just change the headline on our landing page",
  "update the pricing section but leave the rest of the page alone",
  "reword the call to action on this page",
  "fix the wording in the hero of that page",
];

for (const phrasing of ONE_SECTION_PHRASINGS) {
  test(`search_tools ranks pages_write_region FIRST for '${phrasing}'`, async () => {
    const hits = await rankedIds(phrasing);
    assert.equal(
      hits[0]?.id,
      "pages_write_region",
      `landing on anything else here is the incident — got ${hits.map((hit) => hit.id).join(", ") || "(nothing)"}`
    );
  });
}

/**
 * The other half of the discrimination, and the reason both writers' vocabularies were written in
 * opposition rather than as the union of both: adding a region editor must not cannibalize the tool
 * that is genuinely correct for "make me a new page".
 */
const WHOLE_PAGE_PHRASINGS = ["build me a landing page", "rewrite the whole page from scratch"];

for (const phrasing of WHOLE_PAGE_PHRASINGS) {
  test(`search_tools still ranks pages_write_html FIRST for '${phrasing}' — the region tool did not cannibalize it`, async () => {
    const hits = await rankedIds(phrasing);
    assert.equal(hits[0]?.id, "pages_write_html", `got ${hits.map((hit) => hit.id).join(", ")}`);
  });
}

test("search_tools still ranks pages_read_html first for a read", async () => {
  const hits = await rankedIds("what html is on this page right now");
  assert.equal(hits[0]?.id, "pages_read_html", `got ${hits.map((hit) => hit.id).join(", ")}`);
});

test("describe_tool returns pages_write_region's real schema — the handle, the fragment, and the version basis", async () => {
  const result = await surface().executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "describe_tool", input: { id: "pages_write_region" } } });
  const payload = result as { content: string; isError?: boolean };
  assert.ok(!payload.isError, `describe_tool errored: ${payload.content}`);

  const entry = JSON.parse(payload.content) as {
    id: string;
    description: string;
    inputSchema?: {
      required?: string[];
      properties?: Record<string, { type?: string; minimum?: number; minItems?: number; maxItems?: number; description?: string }>;
    };
  };
  assert.equal(entry.id, "pages_write_region");
  // Default-on batching moves the top-level `required` into the per-item contract (same change as
  // agent-plugin-search-discovery's 6664d6df update); all four fields stay required on every item.
  assert.equal(entry.inputSchema?.required, undefined);
  const properties = entry.inputSchema?.properties;
  assert.equal(properties?.items.minItems, 1);
  assert.equal(properties?.items.maxItems, 25);
  // why: N3 (42773ffa) publishes regionId as the canonical region field; handle is an executor-side alias.
  assert.match(properties?.items.description ?? "", /Each item needs id, regionId, html, expectedVersion \(inside each item\)/);
  assert.equal(properties?.expectedVersion.type, "integer");
  assert.equal(properties?.expectedVersion.minimum, 0);
  for (const field of ["id", "regionId", "html"]) assert.equal(properties?.[field].type, "string");

  // The one instruction the model cannot recover from getting wrong — sending the region element
  // back would nest a second one inside the first rather than replace it — must survive any later
  // trim of this description.
  // Jini 0.7.4x words it on the sectioned description's Arguments line.
  assert.match(entry.description, /\nArguments: [^\n]*Send only the inside of the section, such as <h1>New headline<\/h1>\. Do not send its outer element\./);
  assert.match(entry.description, /\nSide effects: Keeps the section’s own tag and attributes\. Replaces its contents/);
});

// The `required` assertion above moved into the batch item contract; this pins that the schema still
// refuses a call missing regionId, single or batched, before any executor (or fake store) is reached.
test("pages_write_region still requires regionId for both single calls and batch items", async () => {
  const s = surface();
  for (const input of [{ id: "page-1", html: "<h1>x</h1>" }, { items: [{ id: "page-1", html: "<h1>x</h1>" }] }]) {
    const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: { name: "execute_delegated_tool", input: { toolId: "pages_write_region", input } } });
    const payload = result as { content: string; isError?: boolean };
    if ("items" in input) {
      const batch = JSON.parse(payload.content) as { succeeded: number; failed: number; results: { ok: boolean; error: string }[] };
      assert.equal(batch.succeeded, 0);
      assert.equal(batch.failed, 1);
      assert.match(batch.results[0]?.error ?? "", /'regionId'.*required/);
    } else {
      assert.equal(payload.isError, true);
      // Jini 0.7.4x refuses at the command contract, naming the JSON Pointer of each missing field.
      assert.match(payload.content, /^\[jini:invalid_command_arguments\] [^\n]*Missing required field "\/regionId"\./);
    }
  }
});
