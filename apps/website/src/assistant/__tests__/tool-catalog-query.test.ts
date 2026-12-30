import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";

import { buildToolCatalogQuery } from "../tool-catalog-query.js";
import { KEYWORD_MARKER } from "../tool-search-keywords.js";
import { nativeToolMetadata } from "../../contracts/core/tool-metadata/index.js";

/**
 * @file Tests this module's OWN contract — seeding a `ToolCatalogQuery` from a `ToolRegistry`-shaped
 * input and delegating to `@jini-ai/sqlite-chat`'s `searchToolCatalog`/`getToolCatalogEntry`. Ranking
 * internals (BM25 scoring, tie-breaking, FTS5 tokenization) are `@jini-ai/sqlite-chat`'s own tested
 * contract (`packages/sqlite/src/db/tool-catalog/__tests__/tool-catalog.test.ts`) and are not
 * re-asserted here — this file only checks that the wiring between the two is correct.
 */

const DESCRIPTORS = [
  { id: "forms_create_definition", description: "Creates a new form definition from a name, a URL slug, and fields.", inputSchema: { type: "object" } },
  { id: "forms_update_definition", description: "Updates an existing form definition's name, field list, or notify config." },
  { id: "identity_user_create", description: "Creates a new human operator user." },
];

function fakeRegistry() {
  return { list: () => DESCRIPTORS };
}

test("search finds a tool by an id-term match", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const hits = catalog.search({ query: "form" }).map((hit) => hit.id);
  assert.deepEqual(hits.sort(), ["forms_create_definition", "forms_update_definition"]);
});

test("search ranks a tool matching more query terms above one matching fewer", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const hits = catalog.search({ query: "form create" });
  assert.equal(hits[0]?.id, "forms_create_definition", "the tool matching both terms must rank first");
});

test("search returns an empty array, not an error, for no matches", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  assert.deepEqual(catalog.search({ query: "nonexistent-keyword-xyz" }), []);
});

test("search respects the limit parameter", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  assert.ok(catalog.search({ query: "a" }, { limit: 1 }).length <= 1);
  const all = catalog.search({ query: "form create" });
  assert.deepEqual(all.map((hit) => hit.id).sort(), ["forms_create_definition", "forms_update_definition", "identity_user_create"]);
  const limited = catalog.search({ query: "form create" }, { limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].id, "forms_create_definition");
});

test("search derives 'source' from the id's domain prefix", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const hit = catalog.search({ query: "identity" })[0];
  assert.equal(hit?.source, "identity");
});

test("every hit carries a positive score", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const hits = catalog.search({ query: "form create user" });
  assert.ok(hits.length > 0);
  for (const hit of hits) assert.ok(hit.score > 0);
});

test("describe returns the full entry including inputSchema for a known id", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const entry = catalog.describe({ id: "forms_create_definition" });
  assert.ok(entry);
  assert.equal(entry.id, "forms_create_definition");
  assert.deepEqual(entry.inputSchema, { type: "object" });
  assert.equal(entry.source, "forms");
});

test("describe returns null, not throws, for an unknown id", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  assert.equal(catalog.describe({ id: "nonexistent_tool" }), null);
});

test("describe content_read lists only registered cards and their first authored sentence", () => {
  const media = { id: "content_read.media_asset", description: `Lists media assets. Includes trashed assets.${KEYWORD_MARKER}hidden vocabulary`, inputSchema: { type: "object" } };
  const theme = { id: "content_read.theme", description: "Reads themes.\nMore guidance." };
  const catalog = buildToolCatalogQuery({ list: () => [media, theme, ...DESCRIPTORS] });
  assert.deepEqual(catalog.describe({ id: "content_read" }), {
    id: "content_read", source: "content", targetToolIds: [media.id, theme.id],
    description: "content_read is a namespace, not a tool; do not invent ids such as content_read.page. Describe a card id below for its inputs, then call that exact id without a resource argument.\ncontent_read.media_asset — Lists media assets.\ncontent_read.theme — Reads themes.",
  });
  assert.equal(catalog.describe({ id: media.id })?.description, "Lists media assets. Includes trashed assets.");
  assert.deepEqual(catalog.describe({ id: media.id })?.inputSchema, media.inputSchema);
  assert.equal(catalog.describe({ id: "content_read.missing" }), null);
  assert.ok(catalog.search({ query: "media" }).every(hit => hit.id !== "content_read"), "the family is a description, not a callable search hit");
});

test("a family without registered cards is absent; a card without prose still has a purpose", () => {
  assert.equal(buildToolCatalogQuery(fakeRegistry()).describe({ id: "content_read" }), null);
  const catalog = buildToolCatalogQuery({ list: () => [{ id: "content_read.media_asset" }] });
  assert.match(catalog.describe({ id: "content_read" })!.description, /content_read\.media_asset — Read media asset\./);
});

test("describe omits inputSchema for a descriptor that declared none", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const entry = catalog.describe({ id: "identity_user_create" });
  assert.ok(entry);
  assert.equal("inputSchema" in entry, false);
  assert.equal(entry.description, "Creates a new human operator user.");
});

test("an empty registry seeds an empty, non-throwing catalog", () => {
  const catalog = buildToolCatalogQuery({ list: () => [] });
  assert.deepEqual(catalog.search({ query: "anything" }), []);
  assert.equal(catalog.describe({ id: "anything" }), null);
});

/**
 * The fold/strip split. Keywords exist to be RANKED on, never to be READ — a tool's description is a
 * contract the model reasons about, so padding it with synonyms to fix search would trade one
 * problem for a worse one. `identity_user_create` is used below because it carries an entry in
 * `TOOL_SEARCH_KEYWORDS` while its authored description ("Creates a new human operator user.")
 * contains none of that vocabulary.
 */
test("search vocabulary makes a tool findable by a word its authored description never contains", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  // "invite" and "staff" appear nowhere in the authored description above.
  for (const term of ["invite", "staff", "account"]) {
    const hits = catalog.search({ query: term }, { limit: 10 }).map((hit) => hit.id);
    assert.ok(hits.includes("identity_user_create"), `expected identity_user_create to rank for "${term}"; got ${hits.join(", ") || "(none)"}`);
  }
});

test("no caller ever sees the folded vocabulary — describe and search both return the AUTHORED description", () => {
  const catalog = buildToolCatalogQuery(fakeRegistry());
  const authored = "Creates a new human operator user.";

  assert.equal(catalog.describe({ id: "identity_user_create" })?.description, authored, "describe must return authored text, not indexed text");
  const hits = catalog.search({ query: "invite" }, { limit: 10 });
  assert.ok(hits.some((hit) => hit.id === "identity_user_create"));
  for (const hit of hits) {
    assert.doesNotMatch(hit.description, /also known as:/, `${hit.id}'s search hit leaked its search vocabulary`);
    const descriptor = DESCRIPTORS.find((entry) => entry.id === hit.id);
    assert.ok(descriptor, `unexpected search hit ${hit.id}`);
    assert.equal(hit.description, descriptor.description);
  }
});

test("search words folded behind a sectioned description are still indexed, and never shown", () => {
  // The shape of every content_read card: prose, a section heading, then folded search words.
  const authored = "Read one saved thing by its id.\n\nUse when: you have the id.";
  const catalog = buildToolCatalogQuery({ list: () => [{ id: "things_read", description: `${authored} — also known as: gadget widget` }] });
  assert.deepEqual(catalog.search({ query: "gadget" }).map((hit) => hit.id), ["things_read"]);
  assert.equal(catalog.describe({ id: "things_read" })?.description, authored);
  assert.doesNotMatch(JSON.stringify([catalog.describe({ id: "things_read" }), catalog.search({ query: "gadget" })]), /widget/);
});

test("a content_read card is found by a search word placed after its sectioned description", () => {
  const catalog = buildToolCatalogQuery({ list: () => [{ id: "content_read.saved_thing", description: "Read one saved thing by its id.\n\nUse when: you have the id. — also known as: gadget" }] });
  assert.deepEqual(catalog.search({ query: "gadget" }).map((hit) => hit.id), ["content_read.saved_thing"]);
});

test("native example queries remain phrase matches when the registration omits search metadata", () => {
  const query = nativeToolMetadata.queries["page.navigate"]?.at(0);
  assert.ok(query, "the tool catalog registers a query handler");
  const competingTool = "open_this_page";
  const registry = { list: () => [
    { id: competingTool, purpose: query, description: query, keywords: query },
    { id: "page.navigate", description: "Move the attached browser to a published screen." },
  ] };
  const catalog = buildToolCatalogQuery(registry);
  const withoutPhrases = buildToolCatalogQuery(registry, { includeDoc2query: false });
  try {
    assert.equal(catalog.search({ query }, { limit: 1 })[0]?.id, "page.navigate");
    assert.equal(withoutPhrases.search({ query }, { limit: 1 })[0]?.id, competingTool);
  } finally {
    catalog.dispose();
    withoutPhrases.dispose();
  }
});

test("a descriptor with no description at all seeds an empty string, both with and without keyword folding", () => {
  const bare = { id: "bare_tool_action", description: undefined };
  const withKeywords = buildToolCatalogQuery({ list: () => [bare] });
  const withoutKeywords = buildToolCatalogQuery({ list: () => [bare] }, { includeSearchKeywords: false });

  // "bare_tool_action" has no TOOL_SEARCH_KEYWORDS entry and no DOC2QUERY entry, so with folding on
  // there is nothing to fold either — both paths land on the same `?? ""` fallback.
  assert.equal(withKeywords.describe({ id: "bare_tool_action" })?.description, "");
  assert.equal(withoutKeywords.describe({ id: "bare_tool_action" })?.description, "");
});

test("an id with no domain prefix (e.g. it starts with the separator) falls back to source 'tovu'", () => {
  const catalog = buildToolCatalogQuery({ list: () => [{ id: "_orphan", description: "An id with no leading domain segment." }] });
  const hit = catalog.search({ query: "orphan" })[0];
  assert.equal(hit?.source, "tovu");
});

test("includeDoc2query: false is forwarded through to indexedDescriptionFor, omitting doc2query questions from the index", () => {
  const withQuestions = buildToolCatalogQuery(fakeRegistry());
  const withoutQuestions = buildToolCatalogQuery(fakeRegistry(), { includeDoc2query: false });

  // "password" appears only in one of identity_user_create's DOC2QUERY questions ("How do I make a
  // new user account with a username and password?") — never in its TOOL_SEARCH_KEYWORDS entry
  // ("add user account new person invite staff admin create") — so it isolates the doc2query fold.
  const withHits = withQuestions.search({ query: "password" }, { limit: 10 }).map((hit) => hit.id);
  assert.ok(withHits.includes("identity_user_create"), "with doc2query included, a doc2query-only term must still find the tool");

  const withoutHits = withoutQuestions.search({ query: "password" }, { limit: 10 }).map((hit) => hit.id);
  assert.equal(withoutHits.includes("identity_user_create"), false, "with doc2query excluded, that same term must no longer find it");

  // The keyword-vocabulary fold is unaffected either way.
  assert.ok(withoutQuestions.search({ query: "invite" }, { limit: 10 }).map((hit) => hit.id).includes("identity_user_create"));
});

test("a tool with no keyword entry is untouched, and the seam can disable folding entirely", () => {
  const withKeywords = buildToolCatalogQuery(fakeRegistry());
  const without = buildToolCatalogQuery(fakeRegistry(), { includeSearchKeywords: false });

  // `forms_update_definition` has no entry in TOOL_SEARCH_KEYWORDS — identical either way.
  assert.equal(withKeywords.describe({ id: "forms_update_definition" })?.description, without.describe({ id: "forms_update_definition" })?.description);

  // And with folding off, the keyword-bearing tool is no longer findable by its vocabulary — which
  // is what proves the earlier assertions are measuring the fold rather than a coincidence.
  assert.equal(without.search({ query: "invite" }, { limit: 10 }).length, 0);
});

test("a finished principal's disposable tool catalog releases its search database", () => {
  const registry = createToolRegistry({});
  const catalog = buildToolCatalogQuery(registry);
  catalog.dispose();
  catalog.dispose();
  assert.throws(() => catalog.search({ query: "read" }), /not open|closed/);
});

test("first search does not serialize the schemas of a disposable catalog", t => {
  const schema = {
    type: "object",
    properties: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [
      `field${index}`, { type: "string", description: "An optional field in the tool's input." },
    ])),
  };
  const tools = Array.from({ length: 320 }, (_, index) => ({
    id: `read_fixture_${index}`,
    inputSchema: schema,
    description: "Read a published page, including its title, tags, and links.",
  }));
  const stringify = t.mock.method(JSON, "stringify");
  const start = performance.now();
  const catalog = buildToolCatalogQuery({ list: () => tools }, { deferIndex: true });
  try {
    assert.equal(catalog.search({ query: "published page" }).length, 5);
    t.diagnostic(`Cold fixture lookup: ${Math.round(performance.now() - start)} ms`);
    assert.equal(stringify.mock.calls.filter(call => call.arguments[0] === schema).length, 0,
      "read-only discovery should keep the registered schema in memory");
    assert.deepEqual(catalog.describe({ id: "read_fixture_0" })?.inputSchema, schema);
    assert.deepEqual(catalog.search({ query: "" }), [], "an empty query must not list the catalog");
  } finally {
    catalog.dispose();
  }
});
