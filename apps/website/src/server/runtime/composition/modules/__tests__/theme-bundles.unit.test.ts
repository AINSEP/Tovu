import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";
import type { PluginDiscoveryRecord } from "@jini-ai/plugins/host/node";
import { discoverAllBuiltInThemes } from "#src/features/theme/index";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "../../app.js";
import { createThemeBundlesModule } from "../theme-bundles.js";

/** Two themes on disk (`studio` needs the faq plugin), real activation rows and the real audited
 *  plugin command behind the real admin ports. Only plugin discovery and its hooks are stubbed. */
async function harness(t: TestContext, { faq = {}, deny }: { faq?: Partial<PluginDiscoveryRecord> | null; deny?: string } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-theme-bundles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writeTheme = (id: string, extra: object) => {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
    fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id, name: id, version: "1.0.0", tier: "declarative", engine: 1, ...extra }));
    fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}');
    fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}");
    for (const name of ["home", "entry"]) fs.writeFileSync(path.join(dir, "templates", `${name}.json`), '{"type":"doc","content":[]}');
  };
  writeTheme("basic", {});
  writeTheme("studio", { plugins: [{ id: "faq", range: "^1" }] });

  const base = createRouteDeps();
  const { workspaceId } = base;
  const plugins = (faq ? [{ id: "faq", name: "FAQ", version: "1.2.0", tier: "tier-3", capabilities: [], hooks: [], hasCode: false, source: "site", status: "valid", errors: [], ...faq }] : []) as unknown as PluginDiscoveryRecord[];
  const switched: string[] = [];
  const presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [{ workspaceId, activeThemeId: "basic", updatedAt: "2026-12-31T00:00:00.000Z" }] });
  const authorize = async ({ permission }: { permission: string }) => permission === deny ? { allowed: false, reason: "insufficient_permission" } : { allowed: true, reason: "matched" };
  const deps = { ...base, authorize: authorize as typeof base.authorize, presentationRepo, themesDir: root,
    themes: discoverAllBuiltInThemes({ dir: root, source: "built-in" }), clock: createFakeClock({ startIso: "2026-12-31T01:00:00.000Z" }),
    discoverPlugins: async () => plugins, listPluginConflicts: async () => new Map(),
    onPluginEnabled: async (id: string) => { switched.push(`on:${id}`); }, onPluginDisabled: (id: string) => { switched.push(`off:${id}`); } };
  const incidents = createRouteIncidentReporter();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "person", workspaceId, kind: "user", roles: [] }; next(); });
  const { registerRoutes } = createThemeBundlesModule(deps);
  assert.ok(registerRoutes, "the module registers its routes");
  registerRoutes({ app, errors: incidents.errors });
  const origin = await startTestServer(app, t);
  const call = async (route: string, body: object, from = origin) => {
    const response = await fetch(`${origin}/api/admin/v1/workspaces/${workspaceId}/theme-bundles/${route}`, { method: "POST", headers: { "content-type": "application/json", origin: from }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  return { call, switched, incidents, plugins, deps,
    activeTheme: async () => (await presentationRepo.findByWorkspaceId({ workspaceId }))?.activeThemeId,
    activation: () => deps.pluginActivationRepo.getActivation({ workspaceId, pluginId: "faq" }) };
}

test("a person turns on a theme's plugin and switches to the theme in one confirmed step", async (t) => {
  const h = await harness(t);
  const plan = await h.call("plan", { themeId: "studio" });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.ready, true);
  assert.deepEqual(plan.body.plugins, [{ id: "faq", name: "FAQ", range: "^1", action: "enable", version: "1.2.0" }]);
  assert.equal(await h.activeTheme(), "basic");
  assert.deepEqual(h.switched, []);

  const done = await h.call("activate", { themeId: "studio", planId: plan.body.planId });
  assert.deepEqual(done, { status: 200, body: { previousThemeId: "basic", activeThemeId: "studio" } });
  assert.equal((await h.activation())?.enabled, true);
  assert.deepEqual(h.switched, ["on:faq"]);
  assert.deepEqual(h.incidents.entries, []);
});

test("a theme without plugins plans no steps", async (t) => {
  const h = await harness(t);
  const { body } = await h.call("plan", { themeId: "basic" });
  assert.deepEqual([body.ready, body.plugins], [true, []]);
});

test("a missing, unusable or wrong-version plugin blocks the switch and changes nothing", async (t) => {
  for (const [faq, expected] of [
    [null, { action: "missing" }],
    [{ version: "2.0.0" }, { action: "conflict", conflict: "version" }],
    [{ status: "invalid" }, { action: "conflict", conflict: "unusable" }],
  ] as const) {
    const h = await harness(t, { faq: faq as never });
    const { body } = await h.call("plan", { themeId: "studio" });
    assert.equal(body.ready, false);
    assert.deepEqual({ ...body.plugins[0], ...expected }, body.plugins[0]);
    const refused = await h.call("activate", { themeId: "studio", planId: body.planId });
    assert.deepEqual([refused.status, refused.body.code], [409, "THEME_BUNDLE_CHANGED"]);
    assert.equal(await h.activeTheme(), "basic");
    assert.deepEqual(h.switched, []);
  }
});

test("a plan reviewed before the plugin changed is refused", async (t) => {
  const h = await harness(t);
  const { body } = await h.call("plan", { themeId: "studio" });
  Object.assign(h.plugins[0]!, { version: "1.3.0" });
  assert.equal((await h.call("activate", { themeId: "studio", planId: body.planId })).status, 409);
  assert.deepEqual(h.switched, []);
});

test("when the theme switch fails, the plugin it turned on goes back off", async (t) => {
  const h = await harness(t);
  const { body } = await h.call("plan", { themeId: "studio" });
  h.deps.presentationRepo.save = async () => { throw new Error("disk is full"); };
  assert.equal((await h.call("activate", { themeId: "studio", planId: body.planId })).status, 500);
  assert.equal(await h.activation(), null);
  assert.deepEqual(h.switched, ["on:faq", "off:faq"]);
  assert.equal(await h.activeTheme(), "basic");
});

test("each permission is needed, an unknown theme is a 404, and another origin is refused", async (t) => {
  const noTheme = await harness(t, { deny: "theme.set" });
  assert.equal((await noTheme.call("plan", { themeId: "studio" })).status, 403);

  const noPlugins = await harness(t, { deny: "admin.plugins.enable" });
  const { body } = await noPlugins.call("plan", { themeId: "studio" });
  assert.equal((await noPlugins.call("activate", { themeId: "studio", planId: body.planId })).status, 403);
  assert.equal(await noPlugins.activeTheme(), "basic");

  const h = await harness(t);
  assert.equal((await h.call("plan", { themeId: "nope" })).status, 404);
  assert.equal((await h.call("plan", {})).status, 400);
  assert.equal((await h.call("plan", { themeId: "studio" }, "https://other.example")).status, 403);
});
