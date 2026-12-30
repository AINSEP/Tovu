import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolDescriptor } from "@jini-ai/core";
import { buildToolCatalogQuery } from "../tool-catalog-query.js";
import { extraOperatorRequests } from "./fixtures/tool-search-extra-operator-requests.js";
import { toolSearchQueries } from "../tool-search-keywords.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";

/**
 * @file Every first-party assistant tool must be findable by a plain-English search for what it
 * does. The listed-case tests (`tool-search-keywords.*.test.ts`) only protect the requests someone
 * thought to write down, so a new tool, or a batch of tools sharing one boilerplate description,
 * could ship that no search ever returns.
 *
 * The query is the tool's own opening sentence, the plain statement of what it does that the model
 * reads in a search result. It must come back within `search_tools`' default shortlist of 10.
 * A tool whose sentence is the same as many other tools' cannot, which is how the check catches a
 * boilerplate-described batch.
 */

const SEARCH_LIMIT = 10;
const SECTION_HEADING = /\s+(?:Use when|Don't use when|Arguments|Returns):/;

/** The statement of what a tool does: its description up to the first sentence end, before any "Use when" section. */
function whatItDoes({ description }: { description: string }): string {
  const beforeSections = description.split(SECTION_HEADING, 1)[0] ?? "";
  return (beforeSections.split(/(?<=[.!?])\s/, 1)[0] ?? "").trim();
}

type Catalog = ReturnType<typeof buildToolCatalogQuery>;

/** Tools no plain-English search returns, each with the query tried and what came back instead. */
function undiscoverable({ catalog, descriptors }: { catalog: Catalog; descriptors: readonly ToolDescriptor[] }): string[] {
  // Search folds a superseded tool into the tool that replaced it, so a hit carries the new id.
  const replacedBy = new Map(descriptors.flatMap((d) => (d.metadata?.search?.aliases ?? []).map((alias) => [alias, d.id] as const)));
  return descriptors.flatMap((descriptor) => {
    const query = whatItDoes({ description: catalog.describe({ id: descriptor.id })?.description ?? descriptor.description ?? "" });
    const hits = query === "" ? [] : catalog.search({ query }, { limit: SEARCH_LIMIT }).map((hit) => hit.id);
    return hits.includes(replacedBy.get(descriptor.id) ?? descriptor.id) ? [] : [`${descriptor.id}: "${query}" -> ${hits.slice(0, 3).join(", ") || "nothing"}`];
  });
}

test("every first-party assistant tool is returned by a plain-English search for what it does", async () => {
  const { registry, catalog } = await realToolCatalog();
  const descriptors = registry.list({});
  assert.ok(descriptors.length > 100, `the real catalog should hold the whole first-party tool set, not ${descriptors.length}`);
  assert.deepEqual(undiscoverable({ catalog, descriptors }), []);
});

test("tools that share one boilerplate description are reported as undiscoverable", async () => {
  const { registry } = await realToolCatalog();
  const [template] = registry.list({});
  assert.ok(template, "the real catalog should have a tool to copy");
  const boilerplate = "Runs an action on the connected service.";
  const clones = Array.from({ length: 30 }, (_, index): ToolDescriptor => ({ ...template, id: `example_action_${index}`, description: boilerplate }));
  const catalog = buildToolCatalogQuery({ list: () => clones });
  const missing = undiscoverable({ catalog, descriptors: clones });
  assert.ok(missing.length >= clones.length - SEARCH_LIMIT, `at most ${SEARCH_LIMIT} identical tools can fit the shortlist, but ${missing.length} of ${clones.length} were reported`);
});

test("a tool with no description is reported rather than skipped", async () => {
  const { registry } = await realToolCatalog();
  const [template] = registry.list({});
  assert.ok(template, "the real catalog should have a tool to copy");
  const blank: ToolDescriptor = { ...template, id: "example_blank", description: "" };
  const catalog = buildToolCatalogQuery({ list: () => [blank] });
  assert.deepEqual(undiscoverable({ catalog, descriptors: [blank] }), ['example_blank: "" -> nothing']);
});

test("each first-party tool is found by an operator request independent of its description", async (t) => {
  const { registry, catalog } = await realToolCatalog();
  t.after(() => catalog.dispose());
  const descriptors = registry.list({});
  const aliases = new Map(descriptors.flatMap(({ id, metadata }) => (metadata?.search?.aliases ?? []).map(alias => [alias, id] as const)));
  const misses = descriptors.flatMap(descriptor => {
    const { id, description = "", metadata } = descriptor;
    const fallback = extraOperatorRequests[id];
    const phrases = [...toolSearchQueries({ toolId: id, metadata }) ?? [], ...(fallback ? [fallback] : [])];
    const queries = phrases.filter(query => !description.toLowerCase().includes(query.toLowerCase()));
    const target = aliases.get(id) ?? id;
    return queries.some(query => catalog.search({ query }, { limit: SEARCH_LIMIT }).some(hit => hit.id === target))
      ? [] : [`${id}: ${queries.join(" | ") || "no independent operator request"}`];
  });
  assert.deepEqual(misses, [], "every registered tool needs a phrase an operator would type and that retrieves it");
});
