import assert from "node:assert/strict";
import test from "node:test";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry, type ToolExecutionContext } from "@jini-ai/core";
import type { ToolContributor, DerivedToolContributor } from "#src/assistant/index";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { barePost, bareDeps, postListPreviewDeps } from "#src/server/inbound/admin-http/routes/posts/__tests__/preview-fixtures";
import { createDraftCaptureOpener } from "../draft-capture.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import { buildAssistantToolRegistrations } from "../../../../assistant/tool-registrations.js";

const publicSite = () => (_req: unknown, res: { statusCode: number; end(body: string): void }) => { res.statusCode = 404; res.end("public site"); };
const opener = (deps: ReturnType<typeof bareDeps>["deps"]) => createDraftCaptureOpener({ ...deps, createSiteApp: publicSite as unknown as typeof deps.createSiteApp });
const get = (url: string, cookie = "") => fetch(url, { redirect: "manual", headers: { cookie } });

/** Follows the capture browser's steps: the entry path hands out a cookie and redirects to the draft. */
async function load(origin: string, path: string) {
  const entry = await get(`${origin}${path}`);
  assert.equal(entry.status, 303);
  const setCookie = entry.headers.get("set-cookie") ?? "";
  const location = entry.headers.get("location") ?? "";
  // The capture router only carries a handoff cookie scoped to exactly the redirect target.
  assert.ok(setCookie.split(/;\s*/).includes(`Path=${location}`));
  const cookie = setCookie.split(";")[0]!;
  const page = await get(`${origin}${location}`, cookie);
  return { location, cookie, status: page.status, html: await page.text() };
}

test("a draft is served to its own capture, repeatedly, and only until the capture ends", async () => {
  const { deps, writes } = bareDeps();
  const site = await opener(deps)({}, { entryId: barePost.id, principalId: "owner" });
  const path = site.previewPath!;
  try {
    const first = await load(site.origin, path);
    assert.equal(first.status, 200);
    assert.match(first.html, /Saved draft/);
    // Neither the address the tool reports nor a guess without the cookie carries access.
    assert.equal(first.location, "/draft-preview");
    assert.equal(await (await get(`${site.origin}${first.location}`)).text(), "public site");
    assert.equal(await (await get(`${site.origin}${path}x`)).text(), "public site");
    // A second width or colour scheme requests the same page again.
    assert.match((await load(site.origin, path)).html, /Saved draft/);
    assert.equal(writes(), 0);
  } finally {
    await site.close();
  }
  await assert.rejects(get(`${site.origin}${path}`));
});

test("themeId renders the draft through that theme instead of the active one", async () => {
  const { deps, post, theme } = postListPreviewDeps({ count: 0, slug: "themed-draft" });
  const other = { ...theme, manifest: { ...theme.manifest, id: "other-theme" }, pages: { page: `<html><body><aside>Other theme</aside><main data-embed-config='{"type":"content"}'></main></body></html>` } };
  deps.themes.push(other);
  const site = await opener(deps)({}, { entryId: post.id, themeId: "other-theme", principalId: "owner" });
  try {
    assert.match((await load(site.origin, site.previewPath!)).html, /Other theme/);
  } finally {
    await site.close();
  }
});

test("an unknown id and a missing permission each say which it was, before anything is served", async () => {
  const { deps } = bareDeps();
  await assert.rejects(opener(deps)({}, { entryId: "no-such-entry", principalId: "owner" }), /no post or page has the id or slug "no-such-entry"/);
  const denied = { ...deps, authorize: async () => ({ allowed: false, reason: "test" }) };
  await assert.rejects(opener(denied)({}, { entryId: barePost.id, principalId: "stranger" }), /not authorized for 'content\.read'/);
});

test("a stalled draft lookup reports a preview timeout without opening a server", { timeout: 1_000 }, async (t) => {
  const { deps } = bareDeps();
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const findById = t.mock.method(deps.postRepo, "findById", async () => {
    deadline.abort(new DOMException("Timed out", "TimeoutError"));
    return new Promise<never>(() => {});
  });
  const createSiteApp = t.mock.fn(() => { throw new Error("a stalled lookup must never open the preview site"); });
  const open = createDraftCaptureOpener({ ...deps, createSiteApp });

  await assert.rejects(open({}, { entryId: barePost.id, principalId: "owner" }), {
    name: "ToolInputError",
    message: /draft preview did not finish/i,
  });
  assert.equal(findById.mock.callCount(), 1);
  assert.equal(createSiteApp.mock.callCount(), 0);
});

test("the registered web_screenshot_page tool resolves entryId through this host", async () => {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: bareDeps().deps }), { surfaces: undefined, options: { contributions } });
  const tool = registrations.find((registration) => registration.descriptor.id === "web_screenshot_page")!;
  // An unknown id is refused before any browser starts, so this needs none.
  const ctx = { executionId: "exec-1", principal: { id: "owner" }, run: { id: "run-1" }, input: { entryId: "no-such-entry" }, signal: new AbortController().signal } as unknown as ToolExecutionContext;
  await assert.rejects(async () => tool.handler(ctx), /no post or page has the id or slug "no-such-entry"/);
});
