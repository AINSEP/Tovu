import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createNoopTracker } from "@jini-ai/observability";
import { decodeApiError } from "@jini-ai/protocol";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import type { NextFunction, Request, Response } from "express";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { InMemoryPresentationSettingsRepo, PresentationSettingsValidationError } from "#src/features/presentation/index";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { type DiscoveredTheme } from "#src/features/theme/index";
import {
  createCapturingResponse,
  extractRouteHandler,
  startTestServer,
} from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminPresentationPatchRoute } from "#src/server/runtime/composition/modules/presentation";
import type { ContentRouteDeps } from "#src/server/runtime/composition/modules/content";
import { THEME_STYLING_REQUIRED_MESSAGE, ThemeStylingRequiredError, UNSTYLED_THEME_MARKER } from "#src/features/theme/active-theme";

/**
 * @file Unit-tier branch coverage for `PATCH .../presentation` (`registerAdminPresentationPatchRoute`).
 * Same bare-app + stubbed-principal + real-in-memory-repo pattern as
 * `admin/seo/__tests__/put-entry.test.ts` / this directory's own `get.test.ts`. The happy path (an
 * existing workspace, switching to a real seeded theme) is already exercised end-to-end by
 * `packet-one-routes.test.ts`; this file targets exactly what that leaves uncovered: the
 * workspace-mismatch 404, the `req.body?.activeThemeId ?? ""` fallback (which doubles as the
 * validation-error catch branch), the not-found catch branch, an unexpected repo failure, and the
 * "active theme vanished out from under a validated id" fallback (see that test's own comment for
 * why this is a real race, not dead code).
 */

const WORKSPACE_ID = "workspace-local";
const PATH = `/api/admin/v1/workspaces/${WORKSPACE_ID}/presentation`;

function buildApp(depsOverrides: Partial<ContentRouteDeps> = {}, routeErrors = createRouteIncidentReporter().errors): express.Express {
  const base = createRouteDeps();
  const deps: ContentRouteDeps = {
    ...base,
    tracker: createNoopTracker({}),
    userRepo: base.userRepo,
    workspaceId: base.workspaceId,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    clock: base.clock,
    idGen: base.idGen,
    postRepo: base.postRepo,
    pluginBeforeSaveHook: base.pluginBeforeSaveHook,
    pagesHtmlStore: base.pagesHtmlStore,
    changeSets: base.changeSets,
    outbox: base.outbox,
    bus: base.bus,
    revertRegistry: base.revertRegistry,
    presentationRepo: base.presentationRepo,
    themes: base.themes,
    themesDir: base.themesDir,
    entryRepo: base.entryRepo,
    mediaRepo: base.mediaRepo,
    transformDefinitionRepo: base.transformDefinitionRepo,
    menuRepo: base.menuRepo,
    removePost: base.removePost,
    forgetRemovedPost: base.forgetRemovedPost,
    packageThemesDir: base.packageThemesDir,
    mediaContentTypeStore: base.mediaContentTypeStore,
    contentTypeRepo: base.contentTypeRepo,
    widgetBindingRepo: base.widgetBindingRepo,
    settingsRepo: base.settingsRepo,
    siteTitlePreservationStore: base.siteTitlePreservationStore,
    workspaceRepo: base.workspaceRepo,
    siteDisplayName: base.siteDisplayName,
    slugChangeCapture: base.slugChangeCapture,
    ...depsOverrides,
  };
  const app = express();
  app.use(express.json());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: "test-principal" };
    next();
  });
  registerAdminPresentationPatchRoute({ errors: routeErrors, app, deps });
  return app;
}

async function patch(t: import("node:test").TestContext, app: express.Express, body: unknown, path = PATH) {
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test("presentation patch: structure drafts use the shared readiness message and cannot save until styled", async () => {
  const base = createRouteDeps();
  const original = base.themes.find(theme => theme.status === "valid");
  assert.ok(original);
  const draft = { ...original, manifest: { ...original.manifest, id: "unstyled-copy" }, css: `/* ${UNSTYLED_THEME_MARKER} */` };
  const before = await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID });
  assert.ok(before);
  assert.notEqual(before.activeThemeId, draft.manifest.id);
  const incidents = createRouteIncidentReporter();
  const app = buildApp({ themes: [...base.themes, draft], presentationRepo: base.presentationRepo }, incidents.errors);
  const denied = await dispatchJsonRequest(app, "PATCH", PATH, { activeThemeId: draft.manifest.id });
  assert.equal(denied.status, 400);
  assert.deepEqual(denied.body, { error: THEME_STYLING_REQUIRED_MESSAGE, code: "THEME_STYLING_REQUIRED" });
  assert.deepEqual(decodeApiError({ body: denied.body }), {
    code: "THEME_STYLING_REQUIRED",
    message: "This structure copy still needs styling. Ask the assistant to finish its design before activating it.",
  });
  assert.equal(incidents.entries.length, 0);
  assert.deepEqual(await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }), before);
  draft.css = "body { color: black; }";
  const accepted = await dispatchJsonRequest(app, "PATCH", PATH, { activeThemeId: draft.manifest.id });
  assert.equal(accepted.status, 200);
  assert.equal((accepted.body as { settings: { activeThemeId: string } }).settings.activeThemeId, draft.manifest.id);
  assert.equal((await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }))?.activeThemeId, draft.manifest.id);
});

test("presentation patch: a validation wrapper cannot hide the typed styling refusal", async () => {
  const base = createRouteDeps();
  const app = buildApp({
    themes: base.themes,
    presentationRepo: {
      findByWorkspaceId: async () => {
        throw new PresentationSettingsValidationError(
          { message: "Choose a valid theme and check its presentation settings." },
          { cause: new ThemeStylingRequiredError() },
        );
      },
      save: record => base.presentationRepo.save(record),
      listAll: () => base.presentationRepo.listAll(),
    },
  });
  const response = await dispatchJsonRequest(app, "PATCH", PATH, { activeThemeId: "tovu-theme" });
  assert.deepEqual(response, { status: 400, body: { error: THEME_STYLING_REQUIRED_MESSAGE, code: "THEME_STYLING_REQUIRED" } });
});

test("presentation patch: mismatched workspaceId 404s", async (t) => {
  const app = buildApp();
  const { status, json } = await patch(t, app, { activeThemeId: "tovu-theme" }, "/api/admin/v1/workspaces/not-real/presentation");
  assert.equal(status, 404);
  assert.deepEqual(json, { error: "workspace was not found" });
});

test("presentation patch: a body with no activeThemeId falls back to '' via `req.body?.activeThemeId ?? \"\"`, which is never an allowed theme id -> 400 PresentationSettingsValidationError", async (t) => {
  const app = buildApp();
  const { status, json } = await patch(t, app, {});
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "theme '' is not supported" });
});

test("presentation patch: no presentation_settings row for the workspace surfaces PresentationSettingsNotFoundError as a 404, even for a validly-shaped theme id", async (t) => {
  const base = createRouteDeps();
  const app = buildApp({ presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [] }), themes: base.themes });
  const { status, json } = await patch(t, app, { activeThemeId: "tovu-theme" });
  assert.equal(status, 404);
  assert.deepEqual(json, {
    error: `presentation settings for workspace '${WORKSPACE_ID}' were not found`,
  });
});

test("presentation patch: a theme that vanishes from `deps.themes` between validation and the post-save lookup still 200s, with empty template/page lists -- a real race (an operator's concurrent theme rescan removing the folder), not dead code: `setActiveTheme`'s own id check runs before its repo call, so the id is proven valid at validation time but `deps.themes` is read again, fresh, after the awaited save", async (t) => {
  const base = createRouteDeps();
  const themes: DiscoveredTheme[] = [...base.themes];
  const app = buildApp({
    themes,
    // `InMemoryPresentationSettingsRepo`'s methods live on its prototype, not as own properties, so
    // `{ ...base.presentationRepo, findByWorkspaceId: ... }` would silently drop `save`/`listAll` --
    // every method below explicitly calls through to the real instance instead.
    presentationRepo: {
      findByWorkspaceId: async ({ workspaceId }: { workspaceId: string }) => {
        const existing = await base.presentationRepo.findByWorkspaceId({ workspaceId });
        // Simulates a concurrent `POST .../themes/rescan` (rescan-themes.ts's `rescanThemes` mutates
        // this exact array in place via `themes.length = 0; themes.push(...)`) landing mid-request,
        // after `setActiveTheme`'s synchronous `allowed.includes(...)` check already passed but
        // before this route's own post-save `findStoredTheme(...)` lookup runs.
        themes.length = 0;
        return existing;
      },
      save: (record) => base.presentationRepo.save(record),
      listAll: () => base.presentationRepo.listAll(),
    },
  });
  const { status, json } = await patch(t, app, { activeThemeId: "tovu-theme" });
  assert.equal(status, 200, JSON.stringify(json));
  const body = json as {
    settings: { activeThemeId: string };
    activeThemeTemplates: string[];
    activeThemeStaticPageIds: string[];
  };
  assert.equal(body.settings.activeThemeId, "tovu-theme");
  assert.deepEqual(body.activeThemeTemplates, []);
  assert.deepEqual(body.activeThemeStaticPageIds, []);
});

test("presentation patch: switching valid themes persists the new id and refreshes both pickers", async (t) => {
  const base = createRouteDeps();
  const fixture = base.themes.find((theme) => theme.status === "valid")!;
  assert.ok(fixture);
  const first: DiscoveredTheme = { ...fixture, manifest: { ...fixture.manifest, id: "picker-first", templates: ["old-template"] }, pages: { old: "old page" } };
  const second: DiscoveredTheme = { ...fixture, manifest: { ...fixture.manifest, id: "picker-second", templates: ["article", "landing"] }, pages: { home: "home page", about: "about page" } };
  const app = buildApp({ themes: [first, second], presentationRepo: base.presentationRepo });
  assert.equal((await patch(t, app, { activeThemeId: first.manifest.id })).status, 200);
  const { status, json } = await patch(t, app, { activeThemeId: second.manifest.id });
  assert.equal(status, 200);
  const body = json as { settings: { activeThemeId: string }; activeThemeTemplates: string[]; activeThemeStaticPageIds: string[] };
  assert.equal(body.settings.activeThemeId, second.manifest.id);
  assert.deepEqual(body.activeThemeTemplates, ["article", "landing"]);
  assert.deepEqual(body.activeThemeStaticPageIds, ["home", "about"]);
  assert.equal((await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }))?.activeThemeId, second.manifest.id);
});

test("presentation patch: denied theme.set preserves the stored active theme", async (t) => {
  const base = createRouteDeps();
  const before = await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID });
  assert.ok(before);
  const app = buildApp({ presentationRepo: base.presentationRepo, authorize: async (input) => {
    assert.equal(input.permission, "theme.set");
    return { allowed: false, reason: "no_grant" };
  } });
  const { status, json } = await patch(t, app, { activeThemeId: NO_THEME_ID });
  assert.equal(status, 403);
  const body = json as { code: string; details: { permission: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "theme.set");
  assertAdminResponse({ actual: await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }), expected: before });
});

test("presentation patch: an unexpected repo failure 500s", async () => {
  const base = createRouteDeps();
  const incidents = createRouteIncidentReporter();
  const app = buildApp({
    // Same explicit-passthrough shape as the race test above -- spreading the class instance would
    // drop `findByWorkspaceId` (a prototype method) and 500 for the wrong reason (a missing method,
    // not the `save` failure this test claims to exercise).
    presentationRepo: {
      findByWorkspaceId: ({ workspaceId }: { workspaceId: string }) => base.presentationRepo.findByWorkspaceId({ workspaceId }),
      save: async () => {
        throw new Error("boom");
      },
      listAll: () => base.presentationRepo.listAll(),
    },
  }, incidents.errors);
  const { status, body: json } = await dispatchJsonRequest(app, "PATCH", PATH, { activeThemeId: "tovu-theme" });
  assert.equal(status, 500);
  assert.equal(incidents.entries.length, 1);
  const errorId = assertRecordedIncidentId({ report: incidents.reports[0] });
  assert.equal((json as { errorId: string }).errorId, errorId);
  assert.deepEqual(decodeApiError({ body: json }).message.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/g), [errorId]);
  assertAdminResponse({ actual: json, expected: { error: "internal error" } }, { failure: {"message":"The presentation setting operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"presentation setting operation"} });
});

test("presentation patch: workspaceId param can never actually be undefined through this app's real composition (a matched `:param` segment is always a populated string) -- its `?? \"\"` fallback is reached by calling the real handler directly, the same type-bypass technique put-entry.test.ts's own equivalent test uses", async (t) => {
  const app = buildApp();
  const handler = extractRouteHandler(app, "patch", "/api/admin/v1/workspaces/:workspaceId/presentation");

  const { res, capture } = createCapturingResponse();
  const req = { params: { workspaceId: undefined }, body: { activeThemeId: "tovu-theme" } } as unknown as Parameters<
    typeof handler
  >[0];
  await handler(req, res);
  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

/**
 * The write allowlist vs. the read catalogue. `patch-active-theme.ts` and `get.ts` used to pass a
 * character-for-character identical `availableThemeIds: validThemeIds(deps.themes)` — same
 * expression, same field name, same import, sibling files in one directory — while meaning two
 * different things. The write allowlist must now carry the no-theme sentinel; the read catalogue
 * must never, because it is echoed to the admin as `AdminPresentation.availableThemeIds` and feeds
 * the theme picker, where the sentinel would render as a blank card.
 *
 * Nothing in the type system, and no other gate, distinguishes them. These two tests are it.
 */

test("presentation patch: the no-theme sentinel is ACCEPTED — this is the write allowlist", async (t) => {
  const base = createRouteDeps();
  const app = buildApp({ presentationRepo: base.presentationRepo });
  const { status, json } = await patch(t, app, { activeThemeId: NO_THEME_ID });

  assert.equal(status, 200, "turning the theme off must be a permitted write, not a 400");
  assert.equal((json as { settings?: { activeThemeId?: string } }).settings?.activeThemeId, NO_THEME_ID);
  assert.equal((await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }))?.activeThemeId, NO_THEME_ID);
});

test("presentation patch: the sentinel is NOT echoed into availableThemeIds — that list is the picker's catalogue", async (t) => {
  const app = buildApp();
  const { json } = await patch(t, app, { activeThemeId: NO_THEME_ID });

  const available = (json as { availableThemeIds?: string[] }).availableThemeIds ?? [];
  assert.ok(available.length > 0, "control: the catalogue must not be empty, or this test proves nothing");
  assert.equal(
    available.includes(NO_THEME_ID),
    false,
    "the sentinel in the read catalogue renders as a blank card in the admin theme picker"
  );
});

test("presentation patch: a garbage theme id is still rejected — widening the allowlist by exactly one value", async (t) => {
  // The guard against "fixed it by accepting everything". Adding the sentinel must not turn the
  // allowlist off.
  const app = buildApp();
  const { status } = await patch(t, app, { activeThemeId: "not-a-real-theme" });
  assert.equal(status, 400);
});

test("presentation reports missing plugins and never switches on an incomplete plan", async t => {
  const base = createRouteDeps();
  const fixture = base.themes.find(theme => theme.status === "valid");
  assert.ok(fixture);
  const target = { ...fixture, manifest: { ...fixture.manifest, id: "studio", plugins: [{ id: "calendar", range: "^1" }] } };
  const before = await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID });
  const app = buildApp({ themes: [target], presentationRepo: base.presentationRepo, discoverPlugins: async () => [] });
  const { status, json } = await patch(t, app, { activeThemeId: "studio" });
  assert.equal(status, 409);
  const { plan } = json as { plan: { ready: boolean; steps: { id: string; action: string }[] } };
  assert.equal(plan.ready, false);
  assert.equal(plan.steps[0]?.id, "calendar");
  assert.equal(plan.steps[0]?.action, "missing");
  assert.deepEqual(await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID }), before);
});

for (const fail of [false, true]) test("reviewed presentation bundle " + (fail ? "rolls back on activation failure" : "activates after installation"), async t => {
  const base = createRouteDeps();
  const fixture = base.themes.find(theme => theme.status === "valid");
  assert.ok(fixture);
  const target = { ...fixture, manifest: { ...fixture.manifest, id: "studio", plugins: [{ id: "calendar", range: "^1" }] } };
  const before = await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID });
  const preview: import("@jini-ai/plugins/host/node").PluginInstallPreview = {
    id: "calendar", name: "Calendar", version: "1.0.0", tier: "tier-3", capabilities: [], hooks: [],
    hasCode: false, digest: "sha256-" + "a".repeat(64), contentTypes: [], conflicts: [],
  };
  const installed: string[] = [];
  const app = buildApp({
    themes: [target], presentationRepo: base.presentationRepo, pluginActivationRepo: base.pluginActivationRepo,
    pluginSourcePolicy: { localInstallEnabled: () => true, confirmEnable: () => false },
    pluginInstaller: {
      preview: async () => preview,
      install: async input => {
        assert.equal(input.expectedDigest, preview.digest);
        installed.push(preview.id);
        return preview;
      },
    },
    discoverPlugins: async () => installed.map(id => ({ ...preview, id, source: "site" as const, status: "valid" as const, errors: [] })),
    onPluginEnabled: async () => { if (fail) throw new Error("Activation failed"); },
    onPluginDisabled: () => {},
  });
  const request = { activeThemeId: "studio", pluginSources: { calendar: { kind: "folder", path: "calendar" } } };
  const review = await patch(t, app, request);
  assert.equal(review.status, 409);
  assert.deepEqual(installed, []);
  const { plan } = review.json as { plan: { planId: string; ready: boolean } };
  assert.equal(plan.ready, true);
  const result = await patch(t, app, { ...request, planId: plan.planId });
  assert.deepEqual(installed, [preview.id]);
  const current = await base.presentationRepo.findByWorkspaceId({ workspaceId: WORKSPACE_ID });
  const activation = await base.pluginActivationRepo.getActivation({ workspaceId: WORKSPACE_ID, pluginId: preview.id });
  assert.equal(activation?.enabled === true, !fail);
  assert.equal(current?.activeThemeId, fail ? before?.activeThemeId : "studio");
  assert.equal(result.status === 200, !fail);
});
