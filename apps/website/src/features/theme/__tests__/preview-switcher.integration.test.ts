import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ToolExecutionContext } from "@jini-ai/core";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
import { createSettingsPrincipalLookup, type SetValueRequired } from "#src/features/settings/index";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { exportSite } from "#src/features/site-export/site-exporter";
import { buildPreviewExportManifest } from "#src/features/site-export/theme-preview-manifest";
import { buildPreviewSwitcherRegistrations } from "../preview-switcher-tools.js";
import { preparePreviewSwitcherWrite, readPreviewSwitcher, readPreviewSwitcherWithRevision } from "../preview-switcher.js";
import { ForbiddenError, ValueValidationFailedError } from "@jini-ai/core/settings";
import type { DiscoveredTheme } from "../theme.js";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { OriginNotVerifiedError } from "@jini-ai/core/contracts/server/verified-origin";

/** Owner dispatch 2026-10-20: the actual composed settings writer, HTTP renderer and exporter. */
async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "tovu-preview-switcher-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  // Boot registers core.consent.* definitions in the background; settle it so ledger checks see only preview writes.
  await deps.siteConsentReady;
  deps.themesDir = join(root, "themes");
  const themes: DiscoveredTheme[] = ["preview-one", "preview-two"].map(id => {
    const dir = join(deps.themesDir, "static", id);
    mkdirSync(join(dir, "css"), { recursive: true });
    // The shared seed owns "/" and "/about" as content pages: a static theme renders them only when it
    // declares them as templates and gives the content a slot, so each fixture theme does both.
    const html = `<!doctype html><html><head><title>${id}</title><link rel="stylesheet" href="../css/theme.css" /></head><body><header style="position:fixed;top:0">Header</header><h1>${id}</h1><a href="/about">About</a><a href="/welcome">Post</a><div data-embed-config='{"type":"content"}'></div></body></html>`;
    writeFileSync(join(dir, "css/theme.css"), `body{color:${id === "preview-one" ? "red" : "blue"}}`);
    return { manifest: { id, name: id, version: "1.0.0", tier: "static", engine: 1, apiVersion: 2, templates: ["index", "about"] }, dir,
      tokens: {}, tokensLight: {}, templates: {}, liquidTemplates: {}, handlebarsTemplates: {},
      pages: { index: html, about: html }, partials: {}, css: "", source: "site", status: "valid", errors: [] };
  });
  deps.themes.splice(0, deps.themes.length, ...themes);
  const presentation = await deps.presentationRepo.findByWorkspaceId({ workspaceId: deps.workspaceId });
  assert.ok(presentation);
  await deps.presentationRepo.save({ ...presentation, activeThemeId: "preview-one" });
  const principals = createSettingsPrincipalLookup({ repo: deps.principalRepo });
  const authorize: SetValueRequired["deps"]["authorize"] = async ({ permission }) => ({ allowed: permission === "theme.set" || permission === "theme.read", reason: "fixture" });
  const writeDeps = { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, principals, authorize };
  const config = { enabled: true, position: "top", themes: [{ themeId: "preview-one", label: "One" }, { themeId: "preview-two", label: "Two" }] };
  const input = { namespace: "core.theme", key: "previewSwitcher", scope: "workspace" as const, workspaceId: deps.workspaceId, callerPrincipalId: "owner", value: config };
  const save = (overrides: Partial<SetValueRequired["input"]> = {}) => deps.set({ deps: writeDeps, input: { ...input, ...overrides } });
  return { deps, config, save, writeDeps, input, root, principals, authorize };
}

test("workspace setting defaults disabled; generic writes validate installed roster, aliases, scope and theme.set before revisions", async t => {
  const f = await fixture(t);
  assert.equal((await readPreviewSwitcher({ ...f.deps, activeThemeId: "preview-one" })).enabled, false);
  await f.save(); // The authorizer grants theme.set only, not settings.workspace.write.
  const before = await f.deps.settingsRepo.maxRevisionSeq();
  await assert.rejects(f.save({ value: { ...f.config, themes: [f.config.themes[0], { themeId: "absent", label: "No" }] } }), /installed themes/);
  await assert.rejects(f.save({ scope: "user", principalId: "owner" }), /Theme preview requires/);
  await assert.rejects(f.deps.set({ deps: { ...f.writeDeps, authorize: async () => ({ allowed: false, reason: "denied" }) }, input: f.input }), /theme.set/);
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
  const definition = await f.deps.settingsRepo.findActiveDefinition({ namespace: "core.theme", key: "previewSwitcher", workspaceId: null });
  assert.ok(definition);
  await f.deps.settingsRepo.saveDefinition({ ...definition, settingId: "preview-alias", namespace: "core.preview-alias", key: "choices", status: "alias", aliasOfNamespace: "core.theme", aliasOfKey: "previewSwitcher" });
  await assert.rejects(f.save({ namespace: "core.preview-alias", key: "choices", value: { ...f.config, themes: [] } }), /Theme preview requires/);
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
  f.deps.themes.push({ ...f.deps.themes[0], manifest: { ...f.deps.themes[0].manifest, id: "preview-three", name: "Three" } });
  await f.deps.presentationRepo.save({ ...(await f.deps.presentationRepo.findByWorkspaceId({ workspaceId: f.deps.workspaceId }))!, activeThemeId: "preview-three" });
  const changed = await readPreviewSwitcher({ ...f.deps, activeThemeId: "preview-three" });
  assert.ok(changed.themes.some(theme => theme.themeId === "preview-three"));
  assert.equal(changed.themes.length, 3);
  assert.deepEqual(await readPreviewSwitcher({ ...f.deps, activeThemeId: "not-installed" }), { enabled: false, themes: [], position: "top" },
    "an enabled roster is inert while the active theme is not an installed, valid theme");
  f.deps.themes.splice(0, 2);
  assert.equal((await readPreviewSwitcher({ ...f.deps, activeThemeId: "preview-three" })).enabled, false);
});

test("preview writes reject another workspace before authorization and require theme.set for this workspace", async t => {
  const f = await fixture(t);
  const authorizations: unknown[] = [];
  const write = { deps: { ...f.writeDeps, authorize: async (input: Parameters<typeof f.authorize>[0]) => {
    authorizations.push(input);
    return { allowed: false, reason: "denied" };
  } }, input: f.input };
  const before = await f.deps.settingsRepo.maxRevisionSeq();
  await assert.rejects(preparePreviewSwitcherWrite({ write: { ...write, input: { ...write.input, workspaceId: "other-workspace" } },
    themes: f.deps.themes, activeThemeId: "preview-one", workspaceId: f.deps.workspaceId }),
  error => error instanceof ValueValidationFailedError && error.message.startsWith("Theme preview requires enabled (boolean)"));
  assert.deepEqual(authorizations, []);
  await assert.rejects(preparePreviewSwitcherWrite({ write, themes: f.deps.themes, activeThemeId: "preview-one", workspaceId: f.deps.workspaceId }),
    error => error instanceof ForbiddenError && error.message === "Theme preview changes require theme.set");
  assert.deepEqual(authorizations, [{ principalId: "owner", workspaceId: f.deps.workspaceId, permission: "theme.set", entityType: "presentation" }]);
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
});

test("a preview read pairs the configuration with the revision of the row it actually observed", async t => {
  const f = await fixture(t);
  const first = await f.save();
  const repo = f.deps.settingsRepo;
  const getWorkspaceValue = repo.getWorkspaceValue.bind(repo);
  const disabled = { enabled: false, themes: [], position: "top" };
  // Advance storage after the read's row has been captured, before returning it to getEffective.
  const read = t.mock.method(repo, "getWorkspaceValue", async (input: Parameters<typeof getWorkspaceValue>[0]) => {
    const row = await getWorkspaceValue(input);
    assert.ok(row);
    await repo.saveWorkspaceValue({ ...row, valueJson: disabled, seq: row.seq + 1 });
    return row;
  });
  assert.deepEqual(await readPreviewSwitcherWithRevision({ ...f.deps, activeThemeId: "preview-one" }),
    { ...f.config, revisionSeq: first.revisionSeq });
  assert.equal(read.mock.callCount(), 1);
  read.mock.restore();
  assert.deepEqual(await readPreviewSwitcherWithRevision({ ...f.deps, activeThemeId: "preview-one" }),
    { ...disabled, revisionSeq: first.revisionSeq + 1 });
});

test("the raw settings writer, uncomposed with the theme policy, refuses a preview write instead of storing it", async t => {
  const f = await fixture(t);
  const { set } = await import("#src/features/settings/settings-write-policies");
  const before = await f.deps.settingsRepo.maxRevisionSeq();
  const { ValueValidationFailedError } = await import("@jini-ai/core/settings");
  await assert.rejects(set({ deps: f.writeDeps, input: f.input }), (error: unknown) =>
    error instanceof ValueValidationFailedError && error.message === "Theme preview write policy is unavailable.");
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
});

test("assistant tools sync the roster from the site folder first, and pass unexpected write faults through unchanged", async t => {
  const f = await fixture(t);
  const fault = new Error("ledger offline");
  const registrations = buildPreviewSwitcherRegistrations({ deps: { ...f.deps, authorize: f.authorize, principalRepo: f.principals, set: async () => { throw fault; } } });
  const call = (id: string, input: unknown = {}) => registrations.find(registration => registration.descriptor.id === id)!
    .handler({ principal: { id: "owner" }, input } as ToolExecutionContext);
  assert.deepEqual(await call("theme_get_preview_switcher"), { enabled: false, themes: [], position: "top", revisionSeq: 0 });
  await assert.rejects(call("theme_update_preview_switcher", { ...f.config, expectedRevisionSeq: 0 }), error => error === fault);
});

test("assistant get/update use the ledger and active-theme permission; denied and invalid tools never write", async t => {
  const f = await fixture(t);
  const registrations = buildPreviewSwitcherRegistrations({ deps: { ...f.deps, authorize: f.authorize, themesDir: undefined, principalRepo: f.principals } });
  const call = (id: string, input: unknown = {}) => {
    const tool = registrations.find(registration => registration.descriptor.id === id);
    assert.ok(tool);
    return tool.handler({ executionId: "preview-test", principal: { id: "owner" }, run: { id: "run" }, input, signal: new AbortController().signal } as ToolExecutionContext);
  };
  assert.equal((await call("theme_get_preview_switcher") as { enabled: boolean }).enabled, false);
  await call("theme_update_preview_switcher", { ...f.config, expectedRevisionSeq: 0 });
  const snapshot = await call("theme_get_preview_switcher");
  assert.ok(snapshot && typeof snapshot === "object" && "revisionSeq" in snapshot && typeof snapshot.revisionSeq === "number");
  assert.deepEqual(snapshot, { ...f.config, revisionSeq: snapshot.revisionSeq });
  const before = await f.deps.settingsRepo.maxRevisionSeq();
  await assert.rejects(call("theme_update_preview_switcher", { ...f.config, themes: [], expectedRevisionSeq: snapshot.revisionSeq }), { name: "ToolInputError" });
  await assert.rejects(call("theme_update_preview_switcher", { ...f.config, themes: [f.config.themes[0], { themeId: "absent", label: "No" }], expectedRevisionSeq: snapshot.revisionSeq }), { name: "ToolInputError" });
  const denied = buildPreviewSwitcherRegistrations({ deps: { ...f.deps, authorize: async () => ({ allowed: false, reason: "no_grant" }), themesDir: undefined, principalRepo: f.principals } });
  const update = denied.find(registration => registration.descriptor.id === "theme_update_preview_switcher")!;
  await assert.rejects(update.handler({ principal: { id: "owner" }, input: f.config } as ToolExecutionContext), /theme.set/);
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
});

test("live server chooses per request; cookie persists, reset clears, canonical and no-store hold; disabled is inert", async t => {
  const f = await fixture(t);
  const url = await startTestServer(createApp(f.deps), t);
  const disabled = await fetch(`${url}/?theme=preview-two`, { headers: { cookie: "tovu_theme_preview=preview-two" } });
  const disabledHtml = await disabled.text();
  assert.match(disabledHtml, /<h1>preview-one<\/h1>/);
  assert.doesNotMatch(disabledHtml, /tovu-theme-preview-host/);
  await f.save();
  const before = await f.deps.settingsRepo.maxRevisionSeq();
  const preview = await fetch(`${url}/?theme=preview-two`);
  const html = await preview.text();
  assert.equal(preview.status, 200);
  assert.match(html, /<h1>preview-two<\/h1>/);
  assert.match(html, /tovu-theme-preview-host/);
  assert.match(html, /rel="canonical" href="http:\/\/localhost:3000\/"/);
  assert.equal(preview.headers.get("cache-control"), "private, no-store");
  const setCookie = preview.headers.get("set-cookie")!;
  assert.match(setCookie, /tovu_theme_preview=preview-two/);
  assert.match(setCookie, /HttpOnly/);
  const cookie = setCookie.split(";")[0];
  const saved = await fetch(`${url}/about`, { headers: { cookie } });
  assert.match(await saved.text(), /<h1>preview-two<\/h1>/);
  assert.equal(saved.headers.get("cache-control"), "private, no-store");
  const normal = await fetch(`${url}/`);
  assert.match(await normal.text(), /<h1>preview-one<\/h1>/);
  const unknown = await fetch(`${url}/?theme=absent`, { headers: { cookie } });
  assert.match(await unknown.text(), /<h1>preview-one<\/h1>/);
  const reset = await fetch(`${url}/?theme=reset`, { headers: { cookie } });
  assert.match(await reset.text(), /<h1>preview-one<\/h1>/);
  assert.match(reset.headers.get("set-cookie")!, /tovu_theme_preview=;/);
  assert.match(reset.headers.get("set-cookie")!, /Expires=Thu, 01 Jan 1970/);
  assert.equal(reset.headers.get("cache-control"), "private, no-store");
  assert.equal(await resolveActiveThemeId(f.deps), "preview-one");
  assert.equal(await f.deps.settingsRepo.maxRevisionSeq(), before);
  const concurrent = await Promise.all(["preview-one", "preview-two"].map(async theme => {
    const response = await fetch(`${url}/?theme=${theme}`);
    assert.match(await response.text(), new RegExp(`<h1>${theme}</h1>`));
  }));
  assert.equal(concurrent.length, 2);
});

test("without a verified workspace origin the live preview keeps a relative canonical instead of inventing a host", async t => {
  const f = await fixture(t);
  await f.save();
  t.mock.method(f.deps.originRegistry, "canonicalOrigin", async () => {
    throw new OriginNotVerifiedError({ message: "no verified origin registered for this workspace" });
  });
  const url = await startTestServer(createApp(f.deps), t);
  const preview = await fetch(`${url}/about?theme=preview-two`);
  const html = await preview.text();
  assert.equal(preview.status, 200);
  assert.match(html, /<h1>preview-two<\/h1>/);
  assert.match(html, /tovu-theme-preview-host/);
  assert.match(html, /<link rel="canonical" href="\/about">/);
  assert.doesNotMatch(html, /tovu-preview\.invalid|localhost:3000\/about/);
});

test("ordinary and cookie-only preview requests do not reissue the preview choice cookie", async t => {
  const f = await fixture(t);
  await f.save();
  const url = await startTestServer(createApp(f.deps), t);

  const ordinary = await fetch(`${url}/about`);
  assert.equal(ordinary.status, 200);
  assert.match(await ordinary.text(), /<h1>preview-one<\/h1>/);
  assert.equal(ordinary.headers.get("set-cookie"), null);

  const selected = await fetch(`${url}/about?theme=preview-two`);
  assert.equal(selected.status, 200);
  assert.match(await selected.text(), /<h1>preview-two<\/h1>/);
  const setCookie = selected.headers.get("set-cookie");
  assert.ok(setCookie);
  assert.match(setCookie, /tovu_theme_preview=preview-two/);
  const reused = await fetch(`${url}/about`, { headers: { cookie: setCookie.split(";")[0]! } });
  assert.equal(reused.status, 200);
  assert.match(await reused.text(), /<h1>preview-two<\/h1>/);
  assert.equal(reused.headers.get("cache-control"), "private, no-store");
  assert.equal(reused.headers.get("set-cookie"), null);
});

test("portable static copies export only the active theme when the preview switcher is enabled", async t => {
  const f = await fixture(t);
  await f.save();
  const preview = await buildPreviewExportManifest({ routeDeps: f.deps });
  assert.equal(preview.themeCount, 2);
  const outputDir = join(f.root, "active-theme-copy");
  const result = await exportSite({ routeDeps: f.deps, outputDir, includeThemePreviews: false });
  assert.ok(result.routes.succeeded.some(route => route.outputFile === "index.html"));
  assert.ok(!result.routes.succeeded.some(route => route.path.startsWith("/_themes/")));
  assert.match(readFileSync(join(outputDir, "index.html"), "utf8"), /<h1>preview-one<\/h1>/);
  assert.ok(!result.assets.succeeded.some(asset => asset.url.includes("/preview-two/")));
  assert.equal(result.themePreview, undefined);
});

test("static manifest and real export include themed pages/assets, noindex, canonical, prefixed navigation and size multiplier", async t => {
  const f = await fixture(t);
  await f.save();
  const { manifest, themeCount } = await buildPreviewExportManifest({ routeDeps: f.deps });
  assert.equal(themeCount, 2);
  assert.ok(manifest.routes.some(route => route.path === "/_themes/preview-two/about"));
  assert.ok(!manifest.routes.some(route => route.path === "/_themes/preview-one/"));
  assert.ok(!manifest.routes.some(route => route.path.startsWith("/_themes/") && ["well-known", "not-found"].includes(route.kind)));
  const outputDir = join(f.root, "export");
  const result = await exportSite({ routeDeps: f.deps, outputDir });
  assert.deepEqual(result.routes.failed, []);
  assert.deepEqual(result.assets.failed, []);
  const variant = readFileSync(join(outputDir, "_themes/preview-two/about/index.html"), "utf8");
  assert.match(variant, /<h1>preview-two<\/h1>/);
  assert.match(variant, /name="robots" content="noindex"/);
  // 2026-10-30: an export never carries the render origin; this fixture sets no public origin, so no canonical.
  assert.doesNotMatch(variant, /localhost/);
  assert.doesNotMatch(variant, /rel="canonical"/);
  assert.match(variant, /href="\/_themes\/preview-two\/about"/);
  assert.match(variant, /href="\/_themes\/preview-two\/welcome"/);
  assert.match(variant, /tovu-theme-preview-host/);
  assert.match(variant, /href="\/theme-assets\/preview-two\/css\/theme.css"/);
  assert.match(readFileSync(join(outputDir, "theme-assets/preview-two/css/theme.css"), "utf8"), /blue/);
  assert.match(readFileSync(join(outputDir, "index.html"), "utf8"), /tovu-theme-preview-host/);
  // No public origin: sitemap.xml needs absolute URLs, so the export omits it.
  assert.equal(existsSync(join(outputDir, "sitemap.xml")), false);
  assert.equal(result.themePreview?.themeCount, 2);
  assert.ok(result.themePreview!.htmlSizeMultiplier > 1);
  assert.ok(result.themePreview!.sizeMultiplier > 1);
  assert.equal(await resolveActiveThemeId(f.deps), "preview-one");
});

test("static-export variants: unknown theme 404s, a bare variant path renders the variant root, and queries survive the prefix strip", async t => {
  const f = await fixture(t);
  await f.save();
  const url = await startTestServer(createApp(f.deps), t);
  const exportHeaders = { "x-tovu-static-export": "1" };
  const unknown = await fetch(`${url}/_themes/absent/about`, { headers: exportHeaders });
  assert.equal(unknown.status, 404);
  const bare = await fetch(`${url}/_themes/preview-two`, { headers: exportHeaders });
  assert.equal(bare.status, 200);
  assert.match(await bare.text(), /<h1>preview-two<\/h1>/);
  assert.equal(bare.headers.get("set-cookie"), null, "static delivery never persists a choice");
  const queried = await fetch(`${url}/_themes/preview-two/about?ref=export`, { headers: exportHeaders });
  assert.equal(queried.status, 200);
  assert.match(await queried.text(), /<h1>preview-two<\/h1>/);
});

test("an enabled switcher is inert when styling is off or no theme is installed, and a failing theme lookup reaches the error handler", async t => {
  const f = await fixture(t);
  await f.save();
  const url = await startTestServer(createApp(f.deps), t);
  const lookup = t.mock.method(f.deps.presentationRepo, "findByWorkspaceId", async () => { throw new Error("presentation store offline"); });
  const failed = await fetch(`${url}/?theme=preview-two`);
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /tovu-theme-preview-host/);
  lookup.mock.restore();

  const presentation = await f.deps.presentationRepo.findByWorkspaceId({ workspaceId: f.deps.workspaceId });
  assert.ok(presentation);
  await f.deps.presentationRepo.save({ ...presentation, activeThemeId: NO_THEME_ID });
  const unstyled = await fetch(`${url}/?theme=preview-two`);
  assert.doesNotMatch(await unstyled.text(), /tovu-theme-preview-host/);
  assert.equal(unstyled.headers.get("set-cookie"), null);

  await f.deps.presentationRepo.save({ ...presentation, activeThemeId: "preview-one" });
  f.deps.themes.splice(0, f.deps.themes.length);
  const empty = await fetch(`${url}/?theme=preview-two`);
  assert.doesNotMatch(await empty.text(), /tovu-theme-preview-host/);
  assert.equal(empty.headers.get("set-cookie"), null);
});
