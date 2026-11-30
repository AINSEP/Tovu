import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { type ToolExecutionContext, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { bindRemoveEntity, createTrashService, InMemoryTrashRepo, type TrashAdapter, type TrashPort } from "@jini-ai/cms/trash";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { discoverAllBuiltInThemes } from "#src/features/theme/index";
import { bindThemeTrashAdapter, ThemeTrashLocationError, themeTrashLocationError } from "#src/features/theme/theme-trash-binding";
import { locateThemeFolder } from "@jini-ai/cms/themes/files/trash";
import { buildTrashThemeRegistrations, createThemeTrashMover, trashThemeDerivedRisk, type TrashThemeToolDeps } from "#src/features/theme/trash-theme-tool";
import { buildTrashRegistry } from "#src/features/trash/registry";
import { reportDirectoryRollbackFailure } from "#src/features/trash/index";
import { THEME_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/theme";
import { createDirectoryTrashAdapter, unhideIfRemoveThrows } from "@jini-ai/cms/trash/adapters/directory";
import { deriveTrashItemRegistrations, type TrashItemToolDeps } from "#src/features/trash/trash-item-tool";
import type { TrashRouteDeps } from "#src/server/runtime/composition/modules/trash";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createTrashModule } from "#src/server/runtime/composition/modules/trash";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file `theme_trash` (2026-10-08) — whole-theme delete through the generic Trash: the folder moves
 * to `<themesDir>-trash/`, a Trash row is written, `trash_restore_item`'s `TrashPort.restore` brings
 * it back, and only the Trash's own (human-confirmed) purge removes bytes. Real folders on disk, the
 * real `createTrashService` over an in-memory repo, no composition root.
 */

const WORKSPACE_ID = "ws-theme-trash";
const PRINCIPAL_ID = "principal-under-test";
const AT = "2026-10-08T01:00:00.000Z";

function themeManifest(id: string): string {
  return JSON.stringify({ id, name: `${id} theme`, version: "1.0.0", tier: "declarative", engine: 1 }, null, 2);
}

function writeTheme(dir: string, id: string): void {
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), themeManifest(id), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}', "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
  fs.writeFileSync(path.join(dir, "templates", "entry.json"), '{"type":"doc","content":[]}', "utf8");
}

interface Harness {
  deps: TrashThemeToolDeps;
  trash: TrashPort;
  repo: InMemoryTrashRepo;
  themesDir: string;
  handler: ToolHandler;
  registrations: ToolRegistration[];
}

/** A site themes root with `basic` (active) and `aurora` at the top level and `nordic` under `static/`. */
function harness(t: test.TestContext, options: { deny?: readonly string[]; rename?: typeof fs.promises.rename } = {}): Harness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-theme-trash-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const themesDir = path.join(root, "themes");
  writeTheme(path.join(themesDir, "basic"), "basic");
  writeTheme(path.join(themesDir, "aurora"), "aurora");
  writeTheme(path.join(themesDir, "static", "nordic"), "nordic");

  const themes = discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" });
  const adapter: TrashAdapter = bindThemeTrashAdapter({ themes, themesDir }, options.rename ? { rename: options.rename } : {});
  const adapters = new Map<string, TrashAdapter>([[THEME_ENTITY_TYPE, adapter]]);
  const repo = new InMemoryTrashRepo({});
  let sequence = 0;
  const trash = createTrashService({
    repo,
    adapters,
    idGen: { newId: () => `trash-${(sequence += 1)}` },
    transaction: ({ work }) => work(),
    entityPolicy: ({ entityType }) => adapters.has(entityType),
  }, { retentionDays: TRASH_RETENTION_DAYS });
  const deps: TrashThemeToolDeps = {
    workspaceId: WORKSPACE_ID,
    themesDir,
    themes,
    authorize: async (request) => {
      const permission = (request as { permission: string }).permission;
      return options.deny?.includes(permission) ? { allowed: false, reason: "insufficient_permission" } : { allowed: true, reason: "matched" };
    },
    clock: createFakeClock({ startIso: AT }),
    presentationRepo: new InMemoryPresentationSettingsRepo({}, { initialRows: [
      { workspaceId: WORKSPACE_ID, activeThemeId: "basic", updatedAt: AT },
    ] }),
    removeTheme: unhideIfRemoveThrows({ adapter, onRollbackError: reportDirectoryRollbackFailure, remove: bindRemoveEntity({ trash, entityType: THEME_ENTITY_TYPE }) }),
  };
  const registrations = buildTrashThemeRegistrations(deps);
  const registration = registrations.find((r) => r.descriptor.id === "theme_trash");
  assert.ok(registration, "expected a 'theme_trash' registration");
  return { deps, trash, repo, themesDir, handler: registration.handler, registrations };
}

function ctxFor(input: unknown): ToolExecutionContext {
  return {
    executionId: "exec-theme-trash",
    principal: { id: PRINCIPAL_ID } as ToolExecutionContext["principal"],
    run: { id: "run-1" } as ToolExecutionContext["run"],
    input,
    signal: new AbortController().signal,
  };
}

function themeIds(deps: TrashThemeToolDeps): string[] {
  return deps.themes.map((theme) => theme.manifest.id).sort();
}

test("theme_trash: wires as a mutating tool, never read-only", (t) => {
  const { registrations } = harness(t);
  assert.deepEqual(registrations.map((r) => r.descriptor.id), ["theme_trash"]);
  assert.equal(trashThemeDerivedRisk.get("theme_trash"), "deletes-durable-state");
  assert.equal(registrations[0]?.descriptor.readOnly, false);
});

test("theme_trash: refuses the ACTIVE theme with the exact message naming it, and moves nothing", async (t) => {
  const { handler, themesDir, deps, repo } = harness(t);

  await assert.rejects(handler(ctxFor({ themeId: "basic" })), {
    message:
      "theme_trash: 'basic' is the active theme, so it cannot be moved to the Trash. " +
      "Switch the site to another theme first (theme_set_active), then trash 'basic'. Nothing was changed.",
  });
  assert.equal(fs.existsSync(path.join(themesDir, "basic", "theme.json")), true);
  assert.deepEqual(themeIds(deps), ["aurora", "basic", "nordic"]);
  assert.equal((await repo.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items.length, 0);
});

test("theme_trash: refuses an unknown theme id, listing the ids that exist", async (t) => {
  const { handler } = harness(t);
  await assert.rejects(handler(ctxFor({ themeId: "missing" })), {
    message: "theme_trash: no theme with id 'missing' (valid ids: aurora, basic, nordic). Nothing was changed.",
  });
});

test("theme_trash: refuses without theme.edit before touching anything", async (t) => {
  const { handler, themesDir } = harness(t, { deny: ["theme.edit"] });
  await assert.rejects(handler(ctxFor({ themeId: "aurora" })));
  assert.equal(fs.existsSync(path.join(themesDir, "aurora", "theme.json")), true);
});

test("theme_trash: moves the WHOLE folder to the Trash, then trash_restore_item's restore brings it back", async (t) => {
  const { handler, themesDir, deps, trash } = harness(t);

  const result = await handler(ctxFor({ themeId: "aurora" }));
  assert.deepEqual(result, { themeId: "aurora", name: "aurora theme", trashed: true });
  assert.equal(fs.existsSync(path.join(themesDir, "aurora")), false);
  assert.equal(fs.readFileSync(path.join(`${themesDir}-trash`, "aurora", "aurora", "styles.css"), "utf8"), "body{margin:0}");
  assert.deepEqual(themeIds(deps), ["basic", "nordic"], "the live registry drops the trashed theme");

  const page = await trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 });
  assert.deepEqual(page.items.map((item) => [item.entityType, item.entityId, item.displayTitle]), [["theme", "aurora", "aurora theme"]]);

  assert.equal(await trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.readFileSync(path.join(themesDir, "aurora", "styles.css"), "utf8"), "body{margin:0}");
  assert.deepEqual(themeIds(deps), ["aurora", "basic", "nordic"], "restore rediscovers the theme");
  assert.equal((await trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items.length, 0);
});

test("theme_trash: stamps the Trash row from a production-shaped Clock (nowMs only, no nowIso)", async (t) => {
  // Regression: the handler once read `routeDeps.clock.nowIso()`, which only the test FakeClock has —
  // `@jini-ai/core`'s `Clock` is `{ nowMs() }`, so every live call threw a TypeError.
  const { handler, deps, trash } = harness(t);
  deps.clock = { nowMs: () => Date.parse(AT) };

  await handler(ctxFor({ themeId: "aurora" }));
  const [item] = (await trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items;
  assert.equal(item?.trashedAt, AT);
});

test("theme_trash: an engine-subfolder theme restores into the SAME subfolder it came from", async (t) => {
  const { handler, themesDir, deps, trash } = harness(t);

  await handler(ctxFor({ themeId: "nordic" }));
  assert.equal(fs.existsSync(path.join(themesDir, "static", "nordic")), false);
  assert.equal(fs.existsSync(path.join(`${themesDir}-trash`, "static", "nordic", "nordic", "theme.json")), true);

  assert.equal(await trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "nordic", at: AT }), "restored");
  assert.equal(fs.existsSync(path.join(themesDir, "static", "nordic", "theme.json")), true);
  assert.deepEqual(themeIds(deps), ["aurora", "basic", "nordic"]);
});

test("theme_trash: only the Trash's own purge removes the bytes", async (t) => {
  const { handler, themesDir, trash } = harness(t);
  await handler(ctxFor({ themeId: "aurora" }));
  const [item] = (await trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items;
  assert.ok(item);

  const report = await trash.purgeSelected({ workspaceId: WORKSPACE_ID, ids: [item.id], actor: { principalId: PRINCIPAL_ID }, authorizeItem: async () => true });
  assert.equal(report.purged, 1);
  assert.equal(fs.existsSync(path.join(`${themesDir}-trash`, "aurora")), false);
  assert.equal(fs.existsSync(path.join(themesDir, "aurora")), false);
});

test("trash_item accepts entityType 'theme' and routes it through theme_trash (active refusal included)", async (t) => {
  const { deps, registrations, themesDir } = harness(t);
  const routeDeps = {
    ...deps,
    isTrashableEntityType: ({ entityType }: { entityType: string }) => entityType === THEME_ENTITY_TYPE,
  } as unknown as TrashItemToolDeps;
  const [trashItem] = deriveTrashItemRegistrations({ registrations, routeDeps });
  assert.ok(trashItem);
  const schema = trashItem.descriptor.inputSchema as { properties: { entityType: { enum: string[] } } };
  assert.deepEqual(schema.properties.entityType.enum, ["theme"]);

  await assert.rejects(trashItem.handler(ctxFor({ entityType: "theme", entityId: "basic" })), /'basic' is the active theme/);
  const outcome = await trashItem.handler(ctxFor({ entityType: "theme", entityId: "aurora" }));
  assert.deepEqual(outcome, { entityType: "theme", entityId: "aurora", via: "theme_trash", outcome: { themeId: "aurora", name: "aurora theme", trashed: true } });
  assert.equal(fs.existsSync(path.join(themesDir, "aurora")), false);
});

/** Gives `id` a stored original at the exact place `seed-site-themes.ts` writes one. */
function writeOriginal(themesDir: string, id: string): string {
  const originalDir = path.join(themesDir, "__original-themes__", "declarative", id);
  writeTheme(originalDir, id);
  return originalDir;
}

test("theme_trash: the theme's stored original goes to the Trash WITH it, and restore puts it back", async (t) => {
  const { handler, themesDir, trash } = harness(t);
  const originalDir = writeOriginal(themesDir, "aurora");
  writeOriginal(themesDir, "basic");

  await handler(ctxFor({ themeId: "aurora" }));
  assert.equal(fs.existsSync(originalDir), false, "a trashed theme leaves no orphan original behind");
  assert.equal(
    fs.existsSync(path.join(`${themesDir}-trash`, "__original-themes__", "declarative", "aurora", "aurora", "theme.json")),
    true
  );
  assert.equal(fs.existsSync(path.join(themesDir, "__original-themes__", "declarative", "basic", "theme.json")), true, "other originals stay");

  assert.equal(await trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.readFileSync(path.join(originalDir, "styles.css"), "utf8"), "body{margin:0}");
  assert.equal(fs.existsSync(path.join(`${themesDir}-trash`, "__original-themes__", "declarative", "aurora")), false);
});

for (const stopAt of ["authorization", "active-theme lookup"] as const) {
  test(`theme_trash: Stop during ${stopAt} preserves the live folder, original and Trash rows`, async t => {
    const h = harness(t);
    const originalDir = writeOriginal(h.themesDir, "aurora");
    const controller = new AbortController();
    const reason = new Error(`owner stopped theme Trash during ${stopAt}`);
    const presentationRepo = h.deps.presentationRepo;
    let lookups = 0;
    let removals = 0;
    h.deps.presentationRepo = {
      findByWorkspaceId: async input => {
        lookups++;
        const row = await presentationRepo.findByWorkspaceId(input);
        if (stopAt === "active-theme lookup") controller.abort(reason);
        return row;
      },
      save: record => presentationRepo.save(record),
      listAll: () => presentationRepo.listAll(),
    };
    h.deps.authorize = async () => {
      if (stopAt === "authorization") controller.abort(reason);
      return { allowed: true, reason: "matched" };
    };
    const removeTheme = h.deps.removeTheme;
    h.deps.removeTheme = async input => { removals++; return removeTheme(input); };
    await assert.rejects(h.handler({ ...ctxFor({ themeId: "aurora" }), signal: controller.signal }), error => error === reason);
    assert.equal(lookups, stopAt === "active-theme lookup" ? 1 : 0);
    assert.equal(removals, 0, "Stop must not enter the Trash service");
    assert.equal(fs.readFileSync(path.join(h.themesDir, "aurora", "styles.css"), "utf8"), "body{margin:0}");
    assert.equal(fs.readFileSync(path.join(originalDir, "styles.css"), "utf8"), "body{margin:0}");
    assert.equal(fs.existsSync(`${h.themesDir}-trash`), false);
    assert.deepEqual(themeIds(h.deps), ["aurora", "basic", "nordic"]);
    assert.deepEqual((await h.trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items, []);
  });
}

test("theme_trash: Stop after the removal commits keeps the successful result and a restorable original", async t => {
  const h = harness(t);
  const originalDir = writeOriginal(h.themesDir, "aurora");
  const controller = new AbortController();
  const removeTheme = h.deps.removeTheme;
  h.deps.removeTheme = async input => {
    const result = await removeTheme(input);
    assert.equal(result.ok, true, "the real Trash service commits before Stop");
    controller.abort(new Error("owner stopped after the theme was trashed"));
    return result;
  };
  assert.deepEqual(await h.handler({ ...ctxFor({ themeId: "aurora" }), signal: controller.signal }),
    { themeId: "aurora", name: "aurora theme", trashed: true });
  assert.equal(controller.signal.aborted, true);
  assert.equal(fs.existsSync(path.join(h.themesDir, "aurora")), false);
  assert.equal(fs.existsSync(originalDir), false);
  assert.deepEqual((await h.trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items.map(item => item.entityId), ["aurora"]);
  assert.equal(await h.trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.readFileSync(path.join(h.themesDir, "aurora", "styles.css"), "utf8"), "body{margin:0}");
  assert.equal(fs.readFileSync(path.join(originalDir, "styles.css"), "utf8"), "body{margin:0}");
});

test("theme_trash: purge removes the parked original along with the theme", async (t) => {
  const { handler, themesDir, trash } = harness(t);
  writeOriginal(themesDir, "aurora");
  await handler(ctxFor({ themeId: "aurora" }));
  const [item] = (await trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items;
  assert.ok(item);

  await trash.purgeSelected({ workspaceId: WORKSPACE_ID, ids: [item.id], actor: { principalId: PRINCIPAL_ID }, authorizeItem: async () => true });
  assert.equal(fs.existsSync(path.join(`${themesDir}-trash`, "__original-themes__", "declarative", "aurora")), false);
  assert.equal(fs.existsSync(path.join(themesDir, "__original-themes__", "declarative", "aurora")), false);
});

/** The admin Trash's generic `POST /trash/items` over the harness's real theme adapter and Trash. */
async function startTrashRoutes(t: test.TestContext, h: Harness, options: { deny?: readonly string[] } = {}): Promise<string> {
  const routeErrors = createRouteIncidentReporter().errors;
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.principal = { id: PRINCIPAL_ID };
    next();
  });
  const trashDeps = {
    workspaceId: WORKSPACE_ID,
    authorize: async (request: { permission: string }) =>
      options.deny?.includes(request.permission) ? { allowed: false, reason: "insufficient_permission" } : { allowed: true, reason: "matched" },
    clock: createFakeClock({ startIso: AT }),
    trash: h.trash,
    registry: buildTrashRegistry(),
    db: {},
    userRepo: {},
    movers: new Map([[THEME_ENTITY_TYPE, createThemeTrashMover(h.deps)]]),
  } as unknown as TrashRouteDeps;
  createTrashModule(trashDeps).registerRoutes?.({ errors: routeErrors, app });
  const baseUrl = await startTestServer(app, t);
  return `${baseUrl}/api/admin/v1/workspaces/${WORKSPACE_ID}/trash/items`;
}

async function postTrashItem(url: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  return { status: res.status, body: await res.json() };
}

test("POST /trash/items accepts type 'theme': the folder and its original go to the Trash, restorable", async (t) => {
  const h = harness(t);
  const originalDir = writeOriginal(h.themesDir, "aurora");
  const url = await startTrashRoutes(t, h);

  assert.deepEqual(await postTrashItem(url, { type: "theme", id: "aurora" }), { status: 200, body: { ok: true, version: null } });
  assert.equal(fs.existsSync(path.join(h.themesDir, "aurora")), false);
  assert.equal(fs.existsSync(originalDir), false);
  assert.deepEqual(themeIds(h.deps), ["basic", "nordic"]);
  const page = await h.trash.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 });
  assert.deepEqual(page.items.map((item) => [item.entityType, item.entityId, item.displayTitle]), [["theme", "aurora", "aurora theme"]]);

  assert.equal(await h.trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.existsSync(path.join(h.themesDir, "aurora", "theme.json")), true);
  assert.equal(fs.existsSync(path.join(originalDir, "theme.json")), true);
});

test("POST /trash/items refuses the active theme (409 THEME_ACTIVE), an unknown id (404) and a missing theme.edit (403)", async (t) => {
  const h = harness(t);
  const url = await startTrashRoutes(t, h);

  assert.deepEqual(await postTrashItem(url, { type: "theme", id: "basic" }), {
    status: 409,
    body: { error: "this is the site's active theme — switch to another theme first", code: "THEME_ACTIVE", count: 0 },
  });
  assert.equal(fs.existsSync(path.join(h.themesDir, "basic", "theme.json")), true);
  assert.deepEqual(await postTrashItem(url, { type: "theme", id: "missing" }), { status: 404, body: { error: "item was not found", code: "NOT_FOUND" } });

  const deniedUrl = await startTrashRoutes(t, h, { deny: ["theme.edit"] });
  const denied = await postTrashItem(deniedUrl, { type: "theme", id: "aurora" });
  assert.equal(denied.status, 403);
  assert.equal(fs.existsSync(path.join(h.themesDir, "aurora", "theme.json")), true);
});

test("theme_trash: when the original cannot follow, the theme's own move is undone and the error surfaces", async (t) => {
  const failOriginal: typeof fs.promises.rename = async (from, to) => {
    if (String(from).includes("__original-themes__")) throw Object.assign(new Error("simulated EIO"), { code: "EIO" });
    return fs.promises.rename(from, to);
  };
  const { handler, themesDir, deps, repo } = harness(t, { rename: failOriginal });
  const originalDir = writeOriginal(themesDir, "aurora");

  await assert.rejects(handler(ctxFor({ themeId: "aurora" })), /simulated EIO/);
  assert.equal(fs.existsSync(path.join(themesDir, "aurora", "theme.json")), true, "the theme folder is back");
  assert.equal(fs.existsSync(path.join(originalDir, "theme.json")), true, "the original never left");
  assert.deepEqual(themeIds(deps), ["aurora", "basic", "nordic"]);
  assert.equal((await repo.list({ workspaceId: WORKSPACE_ID, now: AT, limit: 10 })).items.length, 0);
});

test("theme_trash: a restore refused because a live theme took the id re-parks the original it had moved", async (t) => {
  const { handler, themesDir, trash } = harness(t);
  writeOriginal(themesDir, "aurora");
  await handler(ctxFor({ themeId: "aurora" }));
  writeTheme(path.join(themesDir, "aurora"), "aurora");

  assert.notEqual(await trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.existsSync(path.join(themesDir, "__original-themes__", "declarative", "aurora")), false);
  assert.equal(
    fs.existsSync(path.join(`${themesDir}-trash`, "__original-themes__", "declarative", "aurora", "aurora", "theme.json")),
    true,
    "the original stays with the trashed theme"
  );
});

test("theme_trash: a theme with no stored original trashes and restores without creating a catalog folder", async (t) => {
  const { handler, themesDir, trash } = harness(t);
  await handler(ctxFor({ themeId: "aurora" }));
  assert.equal(await trash.restore({ workspaceId: WORKSPACE_ID, entityType: THEME_ENTITY_TYPE, entityId: "aurora", at: AT }), "restored");
  assert.equal(fs.existsSync(path.join(themesDir, "__original-themes__")), false);
});

test("theme adapter: hiding a theme that is not on disk reports not-found and moves no original", async (t) => {
  const { themesDir, deps } = harness(t);
  const adapter = bindThemeTrashAdapter({ themes: deps.themes, themesDir });
  const originalDir = writeOriginal(themesDir, "ghost");
  assert.deepEqual(await adapter.hide({ workspaceId: WORKSPACE_ID, entityId: "ghost", at: AT, expectedVersion: null }), { ok: false, reason: "not-found" });
  assert.equal(fs.existsSync(path.join(originalDir, "theme.json")), true);
});

test("theme adapter: an original already parked blocks the move, and the theme's own move is undone", async (t) => {
  const { themesDir, deps } = harness(t);
  const adapter = bindThemeTrashAdapter({ themes: deps.themes, themesDir });
  writeOriginal(themesDir, "aurora");
  writeTheme(path.join(`${themesDir}-trash`, "__original-themes__", "declarative", "aurora"), "aurora");
  const result = await adapter.hide({ workspaceId: WORKSPACE_ID, entityId: "aurora", at: AT, expectedVersion: null });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "blocked");
  assert.equal(fs.existsSync(path.join(themesDir, "aurora", "theme.json")), true, "the theme folder is back");
  assert.deepEqual(themeIds(deps), ["aurora", "basic", "nordic"]);
});

test("theme adapter: a restore whose theme move throws re-parks the original it moved, and the error surfaces", async (t) => {
  let failThemeRestore = false;
  const rename: typeof fs.promises.rename = async (from, to) => {
    const source = String(from);
    if (failThemeRestore && source.includes("-trash") && !source.includes("__original-themes__")) {
      throw Object.assign(new Error("simulated restore EIO"), { code: "EIO" });
    }
    return fs.promises.rename(from, to);
  };
  const { themesDir, deps } = harness(t);
  const adapter = bindThemeTrashAdapter({ themes: deps.themes, themesDir }, { rename });
  writeOriginal(themesDir, "aurora");
  assert.equal((await adapter.hide({ workspaceId: WORKSPACE_ID, entityId: "aurora", at: AT, expectedVersion: null })).ok, true);
  failThemeRestore = true;
  await assert.rejects(adapter.unhide({ workspaceId: WORKSPACE_ID, entityId: "aurora", at: AT, expectedVersion: null }), /simulated restore EIO/);
  assert.equal(fs.existsSync(path.join(themesDir, "__original-themes__", "declarative", "aurora")), false, "the original went back to the Trash");
  assert.equal(fs.existsSync(path.join(themesDir, "aurora")), false);
});

test("theme folder location: refuses non-segment ids and a live theme whose folder is not its id under the themes root", async (t) => {
  const { themesDir, deps } = harness(t);
  for (const themeId of ["", ".", "..", "a/b", "a\\b"]) {
    assert.throws(() => locateThemeFolder({ ports: { findTheme: ({ themeId }) => { const theme = deps.themes.find((theme) => theme.manifest.id === themeId); return theme ? { dir: theme.dir, tier: theme.manifest.tier } : undefined; }, locationError: themeTrashLocationError, createDirectoryAdapter: ({ locate }) => createDirectoryTrashAdapter({ entityType: THEME_ENTITY_TYPE, locate }), refresh: () => {} }, themesDir, themeId }), (error: unknown) =>
      error instanceof ThemeTrashLocationError && error.name === "ThemeTrashLocationError" && error.message === `'${themeId}' is not a theme folder name`);
  }
  writeTheme(path.join(themesDir, "renamed-folder"), "drifted");
  writeTheme(path.join(themesDir, "deep", "nested", "lost"), "lost");
  const strays = discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" });
  const { loadTheme } = await import("#src/features/theme/index");
  const themes = [...strays, loadTheme({ themeDir: path.join(themesDir, "deep", "nested", "lost"), id: "lost", source: "built-in" })];
  assert.ok(themes.some((theme) => theme.manifest.id === "drifted"), "fixture: discovery lists the drifted theme");
  for (const themeId of ["drifted", "lost"]) {
    assert.throws(() => locateThemeFolder({ ports: { findTheme: ({ themeId }) => { const theme = themes.find((theme) => theme.manifest.id === themeId); return theme ? { dir: theme.dir, tier: theme.manifest.tier } : undefined; }, locationError: themeTrashLocationError, createDirectoryAdapter: ({ locate }) => createDirectoryTrashAdapter({ entityType: THEME_ENTITY_TYPE, locate }), refresh: () => {} }, themesDir, themeId }), {
      name: "ThemeTrashLocationError",
      message: `theme '${themeId}' is not a folder of this site's themes directory, so it cannot be moved to the Trash`,
    });
  }
});

test("theme folder location: a parked folder with a live theme of the same id reports that live name", async (t) => {
  const { themesDir, deps } = harness(t);
  const parkedDir = path.join(`${themesDir}-trash`, "aurora");
  fs.mkdirSync(parkedDir, { recursive: true });
  assert.deepEqual(locateThemeFolder({ ports: { findTheme: ({ themeId }) => { const theme = deps.themes.find((theme) => theme.manifest.id === themeId); return theme ? { dir: theme.dir, tier: theme.manifest.tier } : undefined; }, locationError: themeTrashLocationError, createDirectoryAdapter: ({ locate }) => createDirectoryTrashAdapter({ entityType: THEME_ENTITY_TYPE, locate }), refresh: () => {} }, themesDir, themeId: "aurora" }), {
    liveParent: path.resolve(themesDir), liveNames: ["aurora"], parkedDir,
  });
  assert.deepEqual(locateThemeFolder({ ports: { findTheme: ({ themeId }) => { const theme = deps.themes.find((theme) => theme.manifest.id === themeId); return theme ? { dir: theme.dir, tier: theme.manifest.tier } : undefined; }, locationError: themeTrashLocationError, createDirectoryAdapter: ({ locate }) => createDirectoryTrashAdapter({ entityType: THEME_ENTITY_TYPE, locate }), refresh: () => {} }, themesDir, themeId: "absent" }), {
    liveParent: path.resolve(themesDir), liveNames: [], parkedDir: path.join(`${themesDir}-trash`, "absent"),
  });
});

test("theme_trash: a second theme with an id already in the Trash is refused by name; the mover returns that outcome", async (t) => {
  const { handler, themesDir, deps } = harness(t);
  await handler(ctxFor({ themeId: "aurora" }));
  writeTheme(path.join(themesDir, "aurora"), "aurora");
  deps.themes.splice(0, deps.themes.length, ...discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" }));
  await assert.rejects(handler(ctxFor({ themeId: "aurora" })), {
    name: "ToolInputError",
    message: "theme_trash: a theme with id 'aurora' is already in the Trash. Restore or permanently delete that one first (trash_list_items). Nothing was changed.",
  });
  const moved = await createThemeTrashMover(deps).move({ entityId: "aurora", actor: { principalId: PRINCIPAL_ID } } as Parameters<ReturnType<typeof createThemeTrashMover>["move"]>[0]);
  assert.equal(moved.ok, false);
  assert.equal(!moved.ok && moved.reason, "blocked");
  assert.equal(fs.existsSync(path.join(themesDir, "aurora", "theme.json")), true, "the live theme stays put");
});

test("theme_trash: a listed theme whose folder vanished is refused with the removal's reason", async (t) => {
  const { handler, themesDir } = harness(t);
  fs.rmSync(path.join(themesDir, "aurora"), { recursive: true });
  await assert.rejects(handler(ctxFor({ themeId: "aurora" })), {
    name: "ToolInputError",
    message: "theme_trash: could not move 'aurora' to the Trash (not-found). Nothing was changed.",
  });
});

test("theme_trash: the contributor names its own domain, builder and risk map", async () => {
  const { contributeTrashThemeTools } = await import("#src/features/theme/trash-theme-tool");
  const contributor = contributeTrashThemeTools();
  assert.equal(contributor.domain, "theme-trash");
  assert.equal(contributor.build, buildTrashThemeRegistrations);
  assert.equal(contributor.risk, trashThemeDerivedRisk);
});
