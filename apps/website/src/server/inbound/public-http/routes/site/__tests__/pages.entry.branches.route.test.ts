/**
 * @file The branches of a collection entry's own page that the themed happy path does not reach: the
 * plain page a themeless site gets, the no-themes answer, a redirect rule claiming the entry's address,
 * and a store failure while the entry is being read. Real HTTP through the composed app.
 */
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { InMemoryContentTypeRepo, type ContentTypeRecord } from "@jini-ai/cms/content-types";
import type { EntryRecord } from "@jini-ai/cms/entries";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";

import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { trashAwareEntryRepo } from "#src/features/entries/__tests__/support/trash-aware-entry-repo";
import { InMemoryPresentationSettingsRepo, type PresentationSettingsRecord } from "#src/features/presentation/index";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { assertVisitorFailureHtml } from "#src/server/__tests__/helpers/assert-visitor-failure";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

const NOW = "2026-09-23T00:00:00.000Z";

async function composedSite(overrides: Record<string, unknown> = {}) {
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const entryRepo = trashAwareEntryRepo();
  const deps = createRouteDeps();
  // Assigned, not spread: the composed closures are bound to this object.
  Object.assign(deps, { contentTypeRepo, entryRepo, ...overrides });
  const { workspaceId } = deps;
  const gadgetType: ContentTypeRecord = {
    workspaceId, key: "gadget", label: "Gadget", status: "active", version: 1,
    fields: [{ name: "colour", kind: "text", required: false, queryable: false }],
  };
  await contentTypeRepo.save(gadgetType);
  const entry: EntryRecord = {
    id: "entry-first", workspaceId, type: "gadget", slug: "first", status: "published", title: "Gadget first",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body of first" }] }] },
    fieldsJson: { ext: { site: { colour: "teal" } } }, publishedAt: NOW, createdAt: NOW, updatedAt: NOW, version: 1,
  };
  await entryRepo.save(entry);
  return { deps, entryRepo, workspaceId };
}

const themeOff = (workspaceId: string) => new InMemoryPresentationSettingsRepo({}, { initialRows: [
  { workspaceId, activeThemeId: NO_THEME_ID, updatedAt: NOW } as PresentationSettingsRecord,
] });

test("with the theme switched off, an entry is a complete unstyled page at its own address", async (t: TestContext) => {
  const { deps, workspaceId } = await composedSite();
  Object.assign(deps, { presentationRepo: themeOff(workspaceId) });
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.doesNotMatch(html, /No themes installed/);
  assert.match(html, /class="site-header"/, "the unstyled document keeps its styling hooks");
  assert.match(html, /Colour: teal/);
  assert.match(html, /Body of first/);
  assert.match(html, /<link rel="canonical" href="[^"]*\/gadget\/first"/, "the canonical is the entry's address, not /first");
});

test("with no themes installed at all, an entry address answers the no-themes error like any other page", async (t: TestContext) => {
  const { deps } = await composedSite({ themes: [] });
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  assert.equal(response.status, 500);
  assert.match(await response.text(), /No themes installed/);
});

test("an override redirect rule claiming an entry's address answers before the entry renders", async (t: TestContext) => {
  const { deps, workspaceId } = await composedSite();
  const record = {
    id: "entry-redirect", workspaceId, matchType: "exact" as const, fromPattern: "/gadget/first", toTarget: "/elsewhere",
    statusCode: 302 as const, status: "active" as const, override: true, priority: 0, source: "manual" as const,
    createdByPrincipal: "system", createdAt: NOW, updatedAt: NOW, version: 1,
  };
  await deps.redirectRepo.save({ record, revision: { redirectId: record.id, workspaceId, seq: 1, state: record, tombstoned: false, actorId: "system", recordedAt: NOW } });
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first`, { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/elsewhere");
});

test("a store failure while reading an entry answers safe HTML with a recorded reference, never the cause", async (t: TestContext) => {
  const { deps, entryRepo } = await composedSite();
  t.mock.method(entryRepo, "findBySlug", async () => { throw new Error("boom (entry store)"); });
  const incidents = createRouteIncidentReporter();
  const baseUrl = await startTestServer(createApp(deps, { errorReporter: incidents.reporter }), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  const html = await response.text();
  assert.equal(response.status, 500);
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.entry.render", diagnostics: [/boom \(entry store\)/] });
  assertVisitorFailureHtml({ html, errorId: errorId! });
  assert.doesNotMatch(html, /boom/);
});

test("an address whose first segment is not a content type is left to the later routes, which apply their own redirects", async (t: TestContext) => {
  const { deps, workspaceId } = await composedSite();
  const record = {
    id: "legacy-redirect", workspaceId, matchType: "exact" as const, fromPattern: "/legacy/old-page", toTarget: "/new-page",
    statusCode: 301 as const, status: "active" as const, override: false, priority: 0, source: "manual" as const,
    createdByPrincipal: "system", createdAt: NOW, updatedAt: NOW, version: 1,
  };
  await deps.redirectRepo.save({ record, revision: { redirectId: record.id, workspaceId, seq: 1, state: record, tombstoned: false, actorId: "system", recordedAt: NOW } });
  const baseUrl = await startTestServer(createApp(deps), t);
  const redirected = await fetch(`${baseUrl}/legacy/old-page`, { redirect: "manual" });
  assert.equal(redirected.status, 301);
  assert.equal(redirected.headers.get("location"), "/new-page");
  assert.equal((await fetch(`${baseUrl}/legacy/other-page`)).status, 404, "an unclaimed address is the site's ordinary not-found");
});

test("a see-more batch asked of an entry that carries no such listing is a not-found, never the entry itself", async (t: TestContext) => {
  const { deps } = await composedSite();
  const baseUrl = await startTestServer(createApp(deps), t);
  const response = await fetch(`${baseUrl}/gadget/first/_more/1/12`);
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /Body of first/);
});

test("a post-not-found raised while reading an entry is a plain 404 and not reported as a fault", async (t: TestContext) => {
  const { deps, entryRepo } = await composedSite();
  t.mock.method(entryRepo, "findBySlug", async () => { throw new PostNotFoundError("entry vanished"); });
  const incidents = createRouteIncidentReporter();
  const baseUrl = await startTestServer(createApp(deps, { errorReporter: incidents.reporter }), t);
  const response = await fetch(`${baseUrl}/gadget/first`);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /404/);
  assert.deepEqual(incidents.entries, [], "ordinary control flow leaves no incident behind");
});
