import { publishEntityTypeLabel } from "@jini-ai/cms/publish/content/ui";
/**
 * @file Plan G1 — the one section table (`sections.ts`) against the real publish-content registry: a
 * contributor no section names would have no Publish button and a raw-id type column; a contributor
 * two sections name would make a scope resolve to the wrong title.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { installFirstPartyPublishContentTypes } from "#src/server/runtime/composition/publish-content-manifest";
import { listPublishContentContributors, resetPublishContentContributorsForTests } from "#src/features/publish-content/type-registry";
import { isBackstopEntityType } from "@jini-ai/cms/publish/trust/grant";

import {
  PUBLISH_SECTIONS,
  publishEntityTypePluralLabel,
  publishSectionById,
  publishSectionForEntityTypes,
} from "../sections.js";

test("every registered publish-content contributor sits in exactly one section", (t) => {
  resetPublishContentContributorsForTests();
  t.after(() => resetPublishContentContributorsForTests());
  installFirstPartyPublishContentTypes();
  const all = listPublishContentContributors().map((c) => c.entityType);
  // The raw "send by hand" backstop types pack only from an explicit row/file selection (never a
  // section scope), so no section names them and they get no Publish button.
  const backstop = all.filter((entityType) => isBackstopEntityType({ entityType }));
  assert.deepEqual([...backstop].sort(), ["raw-file", "raw-row"]);
  const registered = all.filter((entityType) => !isBackstopEntityType({ entityType }));
  assert.ok(registered.length > 0);
  for (const entityType of registered) {
    const owners = PUBLISH_SECTIONS.filter((s) => (s.entityTypes as readonly string[]).includes(entityType));
    assert.equal(owners.length, 1, `${entityType} sits in ${owners.map((s) => s.section).join(", ") || "no section"}`);
  }
  const named = PUBLISH_SECTIONS.flatMap((s) => [...s.entityTypes]);
  assert.deepEqual([...named].sort(), [...registered].sort(), "a section names a type the registry does not hold");
  resetPublishContentContributorsForTests();
});

test("section ids are unique and every section's entityTypes are exactly its typeLabelKeys", () => {
  assert.equal(new Set(PUBLISH_SECTIONS.map((s) => s.section)).size, PUBLISH_SECTIONS.length);
  for (const s of PUBLISH_SECTIONS) assert.deepEqual([...s.entityTypes], Object.keys(s.typeLabelKeys));
  for (const s of PUBLISH_SECTIONS) assert.deepEqual(Object.keys(s.typePluralLabelKeys), Object.keys(s.typeLabelKeys));
});

test("the existing six sections still send exactly what they sent before, plus the active theme", () => {
  const sent = Object.fromEntries(
    ["pages", "posts", "media", "menus", "redirects", "themes"].map((id) => [id, [...publishSectionById({ id })!.entityTypes]]),
  );
  assert.deepEqual(sent, {
    pages: ["page"],
    posts: ["post"],
    media: ["media"],
    menus: ["menu"],
    redirects: ["redirect"],
    // The one deliberate change: the active theme travels with the themes.
    themes: ["theme-files", "active-theme"],
  });
});

test("the new sections send their whole type set", () => {
  assert.deepEqual([...publishSectionById({ id: "forms" })!.entityTypes], ["form"]);
  assert.deepEqual([...publishSectionById({ id: "collections" })!.entityTypes], ["content-type", "collection-entry"]);
  assert.deepEqual([...publishSectionById({ id: "categories" })!.entityTypes], ["taxonomy", "term"]);
  assert.deepEqual([...publishSectionById({ id: "widgets" })!.entityTypes], ["widget", "widget-area"]);
  assert.deepEqual([...publishSectionById({ id: "settings" })!.entityTypes], ["site-setting"]);
  assert.equal(publishSectionById({ id: "nope" }), undefined);
});

test("publishSectionForEntityTypes matches a whole set in any order, and nothing else", () => {
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["term", "taxonomy"] })?.section, "categories");
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["page"] })?.section, "pages");
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["taxonomy"] }), undefined);
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["page", "post"] }), undefined);
  assert.equal(publishSectionForEntityTypes({ entityTypes: [] }), undefined);
});

test("publishEntityTypeLabel names each type for an owner and falls back to the raw id", () => {
  assert.equal(publishEntityTypeLabel({ entityType: "theme-files", sections: PUBLISH_SECTIONS }), "Theme");
  assert.equal(publishEntityTypeLabel({ entityType: "collection-entry", sections: PUBLISH_SECTIONS }), "Entry");
  assert.equal(publishEntityTypeLabel({ entityType: "widget-area", sections: PUBLISH_SECTIONS }), "Widget region");
  assert.equal(publishEntityTypeLabel({ entityType: "site-setting", sections: PUBLISH_SECTIONS }), "Site setting");
  assert.equal(publishEntityTypeLabel({ entityType: "active-theme", sections: PUBLISH_SECTIONS }), "Active theme");
  assert.equal(publishEntityTypeLabel({ entityType: "something-new", sections: PUBLISH_SECTIONS }), "something-new");
});

test("publishEntityTypePluralLabel names each type in the plural and falls back to the raw id", () => {
  assert.equal(publishEntityTypePluralLabel({ entityType: "form" }), "Forms");
  assert.equal(publishEntityTypePluralLabel({ entityType: "theme-files" }), "Themes");
  assert.equal(publishEntityTypePluralLabel({ entityType: "collection-entry" }), "Entries");
  assert.equal(publishEntityTypePluralLabel({ entityType: "taxonomy" }), "Taxonomies");
  assert.equal(publishEntityTypePluralLabel({ entityType: "widget-area" }), "Widget regions");
  assert.equal(publishEntityTypePluralLabel({ entityType: "media" }), "Media");
  assert.equal(publishEntityTypePluralLabel({ entityType: "something-new" }), "something-new");
});
