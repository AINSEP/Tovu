import assert from "node:assert/strict";
import test from "node:test";

import { duplicateThemeIds, findStoredTheme, findTheme, validThemeIds } from "../theme-discovery.js";
import { resolveTemplateId } from "../render-contract.js";
import { type DiscoveredTheme } from "../theme.js";

/** Characterize the shared route matrix with declarative, Liquid and Handlebars source values. */

test("resolveTemplateId: route 'home' resolves to 'home' when templates.home exists", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { home: {} } }), "home");
});

test("discovered IDs expose collisions and invalid themes while stored lookup prefers the current name", () => {
  const retired = { manifest: { id: "basic" }, status: "valid" } as DiscoveredTheme;
  const current = { manifest: { id: "tovu-theme" }, status: "valid" } as DiscoveredTheme;
  const invalid = { manifest: { id: "broken" }, status: "invalid" } as DiscoveredTheme;
  const themes = [retired, invalid, current, retired, invalid, retired];
  assert.deepEqual(duplicateThemeIds({ themes }), ["basic", "broken"]);
  assert.deepEqual(validThemeIds({ themes }), ["basic", "tovu-theme", "basic", "basic"]);
  assert.equal(findTheme({ themes, id: "basic" }), retired);
  assert.equal(findTheme({ themes, id: "broken" }), invalid);
  assert.equal(findTheme({ themes, id: "missing" }), undefined);
  for (const id of ["basic", "tovu-theme"]) {
    assert.equal(findStoredTheme({ themes, id }), current);
    assert.equal(findStoredTheme({ themes: [retired], id }), retired);
  }
  assert.equal(findStoredTheme({ themes, id: "missing" }), undefined);
});

test("resolveTemplateId: route 'home' resolves to null when templates.home is absent — no fallthrough", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { post: {}, entry: {} } }), null);
});

test("resolveTemplateId: route 'products' resolves to 'products' when present, own-named only", () => {
  assert.equal(resolveTemplateId({ route: "products", templates: { products: {} } }), "products");
});

test("resolveTemplateId: route 'products' resolves to null when absent — no fallthrough to entry", () => {
  assert.equal(resolveTemplateId({ route: "products", templates: { entry: {} } }), null);
});

test("resolveTemplateId: route 'product' resolves to 'product' when present, own-named only", () => {
  assert.equal(resolveTemplateId({ route: "product", templates: { product: {} } }), "product");
});

test("resolveTemplateId: route 'product' resolves to null when absent — no fallthrough to entry", () => {
  assert.equal(resolveTemplateId({ route: "product", templates: { entry: {} } }), null);
});

test("resolveTemplateId: route 'post' resolves to 'post' when templates.post exists", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: { post: {}, entry: {} } }), "post");
});

test("resolveTemplateId: route 'post' falls through to 'entry' when templates.post is absent", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: { entry: {} } }), "entry");
});

test("resolveTemplateId: route 'post' resolves to null when neither post nor entry exists", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: {} }), null);
});

test("resolveTemplateId (Liquid): route 'home' resolves to 'home' when liquidTemplates.home exists", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { home: "{{x}}" } }), "home");
});

test("resolveTemplateId (Liquid): route 'home' resolves to null when absent", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { post: "{{x}}" } }), null);
});

test("resolveTemplateId (Liquid): route 'products' own-named only, no fallthrough", () => {
  assert.equal(resolveTemplateId({ route: "products", templates: { entry: "{{x}}" } }), null);
  assert.equal(resolveTemplateId({ route: "products", templates: { products: "{{x}}" } }), "products");
});

test("resolveTemplateId (Liquid): route 'product' own-named only, no fallthrough", () => {
  assert.equal(resolveTemplateId({ route: "product", templates: { entry: "{{x}}" } }), null);
  assert.equal(resolveTemplateId({ route: "product", templates: { product: "{{x}}" } }), "product");
});

test("resolveTemplateId (Liquid): route 'post' resolves to 'post' when present", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: { post: "{{x}}", entry: "{{y}}" } }), "post");
});

test("resolveTemplateId (Liquid): route 'post' falls through to 'entry' when post is absent", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: { entry: "{{y}}" } }), "entry");
});

test("resolveTemplateId (Liquid): route 'post' resolves to null when neither post nor entry exists", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: {} }), null);
});

test("resolveTemplateId (Handlebars): route 'home' resolves to 'home' when handlebarsTemplates.home exists", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { home: "{{x}}" } }), "home");
});

test("resolveTemplateId (Handlebars): route 'home' resolves to null when absent", () => {
  assert.equal(resolveTemplateId({ route: "home", templates: { post: "{{x}}" } }), null);
});

test("resolveTemplateId (Handlebars): route 'products' own-named only, no fallthrough", () => {
  assert.equal(resolveTemplateId({ route: "products", templates: { entry: "{{x}}" } }), null);
  assert.equal(
    resolveTemplateId({ route: "products", templates: { products: "{{x}}" } }),
    "products"
  );
});

test("resolveTemplateId (Handlebars): route 'product' own-named only, no fallthrough", () => {
  assert.equal(resolveTemplateId({ route: "product", templates: { entry: "{{x}}" } }), null);
  assert.equal(
    resolveTemplateId({ route: "product", templates: { product: "{{x}}" } }),
    "product"
  );
});

test("resolveTemplateId (Handlebars): route 'post' resolves to 'post' when present", () => {
  assert.equal(
    resolveTemplateId({ route: "post", templates: { post: "{{x}}", entry: "{{y}}" } }),
    "post"
  );
});

test("resolveTemplateId (Handlebars): route 'post' falls through to 'entry' when post is absent", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: { entry: "{{y}}" } }), "entry");
});

test("resolveTemplateId (Handlebars): route 'post' resolves to null when neither post nor entry exists", () => {
  assert.equal(resolveTemplateId({ route: "post", templates: {} }), null);
});

test("empty Liquid and Handlebars overrides fall through to entry, then to no template", () => {
  // w2-205 cut the Liquid/Handlebars field-name wrappers; resolveTemplateId is the live owner both engines use.
  assert.equal(resolveTemplateId({ route: "post", templates: { post: "", entry: "<article>{{ post.title }}</article>" } }), "entry");
  assert.equal(resolveTemplateId({ route: "post", templates: { post: "", entry: "" } }), null);
  assert.equal(resolveTemplateId({ route: "post", templates: { post: "", entry: "<article>{{post.title}}</article>" } }), "entry");
  assert.equal(resolveTemplateId({ route: "post", templates: { post: "", entry: "" } }), null);
  assert.equal(resolveTemplateId({ route: "post", templates: { post: null, entry: { type: "doc", content: [] } } }), "entry");
  assert.equal(resolveTemplateId({ route: "post", templates: { post: null, entry: null } }), null);
});
