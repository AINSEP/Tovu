import { createContributionRegistry, createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import type { ToolContributor as OwnedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ToolExecutionContext, ToolHandler } from "@jini-ai/core";


import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { discoverAllBuiltInThemes, themeRosterPorts } from "#src/features/theme/index";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
import {
  buildSetActiveThemeRegistrations,
  contributeSetActiveThemeTools,
  setActiveThemeDerivedRisk,
  type SetActiveThemeToolDeps,
} from "#src/features/theme/set-active-theme-tool";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { THEME_STYLING_REQUIRED_MESSAGE, UNSTYLED_THEME_MARKER } from "#src/features/theme/active-theme";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
};

/**
 * @file `theme_set_active` (F7a, 2026-09-24) — TDD certification for the agent-tool half of
 * `setActiveTheme`/`resolveActiveThemeId`. The admin PATCH route's own branch coverage
 * (`server/inbound/admin-http/routes/presentation/__tests__/patch-active-theme.test.ts`) already
 * certifies the underlying domain calls; this suite targets the tool-wiring seam only: input shape,
 * ADR-021 authorization, the returned `previousThemeId`, and that both write paths share exactly one
 * `writableThemeIds` allowlist.
 *
 * Same fake-deps-not-full-composition shape `features/sites/__tests__/tool-registrations.unit.test.ts`
 * uses, for the same reason: this domain's own narrow deps type is the seam worth proving directly.
 */

const WORKSPACE_ID = "ws-theme-set-active";
const PRINCIPAL_ID = "principal-under-test";
const SEEDED_AT = "2026-09-24T00:00:00.000Z";

function themeManifest(id: string): string {
  return JSON.stringify({ id, name: id, version: "1.0.0", tier: "declarative", engine: 1 }, null, 2);
}

/** A themes root with two independently-valid declarative themes — the minimum needed to prove a
 *  real switch between two real ids, not just a no-op. */
function makeThemesRoot(ids: readonly string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-theme-set-active-"));
  for (const id of ids) {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
    fs.writeFileSync(path.join(dir, "theme.json"), themeManifest(id), "utf8");
    fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}', "utf8");
    fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}", "utf8");
    fs.writeFileSync(path.join(dir, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
    fs.writeFileSync(path.join(dir, "templates", "entry.json"), '{"type":"doc","content":[]}', "utf8");
  }
  return root;
}

interface FakeDepsOptions {
  allow?: boolean;
  seededActiveThemeId?: string;
}

function fakeDeps(options: FakeDepsOptions = {}): SetActiveThemeToolDeps {
  const themesDir = makeThemesRoot(["basic", "aurora"]);
  const themes = discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" });
  const presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [
    { workspaceId: WORKSPACE_ID, activeThemeId: options.seededActiveThemeId ?? "basic", updatedAt: SEEDED_AT },
  ] });

  return {
    workspaceId: WORKSPACE_ID,
    authorize: async () =>
      options.allow === false ? { allowed: false, reason: "insufficient_permission" } : { allowed: true, reason: "matched" },
    clock: createFakeClock({ startIso: "2026-09-24T01:00:00.000Z" }),
    themes,
    presentationRepo,
  };
}

function ctxFor(input: unknown): ToolExecutionContext {
  return {
    executionId: "exec-theme-set-active",
    principal: { id: PRINCIPAL_ID } as ToolExecutionContext["principal"],
    run: { id: "run-1" } as ToolExecutionContext["run"],
    input,
    signal: new AbortController().signal,
  };
}

function handlerFor(routeDeps: SetActiveThemeToolDeps): ToolHandler {
  const registrations = buildSetActiveThemeRegistrations(routeDeps);
  const registration = registrations.find((r) => r.descriptor.id === "theme_set_active");
  assert.ok(registration, "expected a 'theme_set_active' registration");
  return registration.handler;
}

test("theme_set_active: a marked structure copy refuses without saving, then activates after styling", async () => {
  const deps = fakeDeps();
  const draft = deps.themes.find(t => t.manifest.id === "aurora")!;
  draft.css = `/* ${UNSTYLED_THEME_MARKER} */`;
  await assert.rejects(() => handlerFor(deps)(ctxFor({ themeId: "aurora" })), { message: THEME_STYLING_REQUIRED_MESSAGE });
  assert.equal(await resolveActiveThemeId(deps), "basic");
  draft.css = "body { color: black; }";
  assert.deepEqual(await handlerFor(deps)(ctxFor({ themeId: "aurora" })), { previousThemeId: "basic", activeThemeId: "aurora" });
});

test("theme_set_active: wires with a published schema and a cross-checked risk class", () => {
  const routeDeps = fakeDeps();
  const registrations = buildSetActiveThemeRegistrations(routeDeps);

  assert.deepEqual(registrations.map((r) => r.descriptor.id), ["theme_set_active"]);
  assert.ok(registrations[0]);
  assert.ok(registrations[0].descriptor.inputSchema, "must publish an input schema");
  assert.ok(setActiveThemeDerivedRisk.has("theme_set_active"));
  assert.equal(registrations[0].descriptor.readOnly, false, "a durable-state write must not be read-only");
});

test("switching a theme advertises themeId as the single canonical argument before the first call", () => {
  const [registration] = buildSetActiveThemeRegistrations(fakeDeps());
  assert.ok(registration);
  assert.ok(registration.descriptor.description);
  assert.match(registration.descriptor.description, /Send only.*themeId/);
  const schema = registration.descriptor.inputSchema as { properties: { themeId: { aliases: string[] } } };
  assert.ok(schema.properties.themeId.aliases.includes("activeThemeId"));
});

test("switching a theme accepts activeThemeId through the shared execution gate", async () => {
  const deps = fakeDeps();
  const registry = createToolRegistry({});
  for (const registration of buildSetActiveThemeRegistrations(deps)) registry.register(registration);
  const executor = createToolExecutor({ registry });
  const result = await executor.execute({ principal: { id: PRINCIPAL_ID }, run: { id: "theme-alias" },
    toolId: "theme_set_active", input: { activeThemeId: "aurora" } });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(await resolveActiveThemeId(deps), "aurora");
  assert.deepEqual((result.output as { normalizationNotes: string[] }).normalizationNotes, ["activeThemeId→themeId"]);
});

test("theme_set_active: the contributor registers under its own domain key, distinct from the themes file-op domain", () => {
  contributions.contributors.clear({});
  contributions.contributors.register({ contribution: contributeSetActiveThemeTools() });

  const contributors = contributions.contributors.list({});
  assert.equal(contributors.length, 1);
  assert.equal(contributors[0]!.domain, "theme-set-active");
  contributions.contributors.clear({});
});

test("theme_set_active: switches from basic to a second valid theme, returning the previous id, and resolveActiveThemeId reflects the switch", async () => {
  const routeDeps = fakeDeps();
  const handler = handlerFor(routeDeps);

  const result = await handler(ctxFor({ themeId: "aurora" }));

  assert.deepEqual(result, { previousThemeId: "basic", activeThemeId: "aurora" });
  assert.equal(await resolveActiveThemeId(routeDeps), "aurora");
});

test("theme_set_active: switching back returns the stored non-default previous theme", async (t) => {
  const deps = fakeDeps({ seededActiveThemeId: "aurora" });
  t.after(() => fs.rmSync(path.dirname(deps.themes[0]!.dir), { recursive: true, force: true }));
  assert.equal(await resolveActiveThemeId(deps), "aurora");

  assert.deepEqual(await handlerFor(deps)(ctxFor({ themeId: "basic" })), {
    previousThemeId: "aurora", activeThemeId: "basic",
  });
  assert.equal(await resolveActiveThemeId(deps), "basic");
  assert.deepEqual(await handlerFor(deps)(ctxFor({ themeId: "aurora" })), {
    previousThemeId: "basic", activeThemeId: "aurora",
  });
  assert.equal(await resolveActiveThemeId(deps), "aurora");
});

test("theme_set_active: accepts the no-theme sentinel — the write allowlist `writableThemeIds` shares with the admin PATCH route", async () => {
  const routeDeps = fakeDeps();
  const handler = handlerFor(routeDeps);

  const result = await handler(ctxFor({ themeId: NO_THEME_ID }));

  assert.deepEqual(result, { previousThemeId: "basic", activeThemeId: NO_THEME_ID });
});

test("theme_set_active: an unknown theme id is rejected by name, and settings are left unchanged", async () => {
  const routeDeps = fakeDeps();
  const handler = handlerFor(routeDeps);

  await assert.rejects(
    () => handler(ctxFor({ themeId: "not-a-real-theme" })),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /not-a-real-theme/);
      return true;
    }
  );
  assert.equal(await resolveActiveThemeId(routeDeps), "basic", "a rejected switch must not have written");
});

test("theme_set_active: refuses a principal without theme.set, without writing", async () => {
  const routeDeps = fakeDeps({ allow: false });
  const handler = handlerFor(routeDeps);

  await assert.rejects(() => handler(ctxFor({ themeId: "aurora" })), /not authorized/);
  assert.equal(await resolveActiveThemeId(routeDeps), "basic", "a refused call must not have written");
});

test("theme_set_active: checks exactly the theme.set permission", async () => {
  const asked: string[] = [];
  const routeDeps: SetActiveThemeToolDeps = {
    ...fakeDeps(),
    authorize: async (request) => {
      asked.push((request as { permission: string }).permission);
      return { allowed: true, reason: "matched" };
    },
  };

  await handlerFor(routeDeps)(ctxFor({ themeId: "aurora" }));
  assert.deepEqual(asked, ["theme.set"]);
});

/** {@link fakeDeps} with `themesDir` wired, the way the real site composes it — the roster then
 *  follows the folder (`syncThemeRoster`) and the public-render check has a folder to check. */
function fakeDepsOnDisk(): SetActiveThemeToolDeps & { themesDir: string } {
  const base = fakeDeps();
  const themesDir = path.dirname(base.themes[0]!.dir);
  return { ...base, themesDir };
}

test("theme_set_active: activates a theme another process created after this one booted (2026-10-08 luvira)", async () => {
  const routeDeps = fakeDepsOnDisk();
  syncRoster(routeDeps);
  // Another process (the web server's admin Duplicate, or a second daemon) adds a folder; this
  // process's roster was never told.
  writeThemeFolder(path.join(routeDeps.themesDir, "editorial-rose"), "editorial-rose");

  const result = await handlerFor(routeDeps)(ctxFor({ themeId: "editorial-rose" }));

  assert.deepEqual(result, { previousThemeId: "basic", activeThemeId: "editorial-rose" });
});

test("theme_set_active: fails loudly — and restores the previous theme — when the public render of / would not resolve the theme", async () => {
  const routeDeps = fakeDepsOnDisk();
  syncRoster(routeDeps);
  // Broken on disk without anything telling this roster: still listed as valid in memory, but the
  // site's next render (which re-reads the folder) cannot use it and would fall back.
  fs.writeFileSync(path.join(routeDeps.themesDir, "aurora", "theme.json"), "{ not json", "utf8");

  await assert.rejects(
    () => handlerFor(routeDeps)(ctxFor({ themeId: "aurora" })),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /'aurora'/);
      assert.match(err.message, /fall back/);
      assert.match(err.message, /'basic'/);
      return true;
    }
  );
  assert.equal(await resolveActiveThemeId(routeDeps), "basic", "the previous theme must be restored, not left pointing at a fallback");
});

function writeThemeFolder(dir: string, id: string): void {
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), themeManifest(id), "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}', "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
  fs.writeFileSync(path.join(dir, "templates", "entry.json"), '{"type":"doc","content":[]}', "utf8");
}

/** What `deps.ts` does right after boot discovery. */
function syncRoster(routeDeps: { themes: SetActiveThemeToolDeps["themes"]; themesDir: string }): void {
  syncThemeRoster({ ...themeRosterPorts, themes: routeDeps.themes, themesDir: routeDeps.themesDir });
}
