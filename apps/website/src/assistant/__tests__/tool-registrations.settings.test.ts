import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import type { AgentToolDefinition as SettingsAgentToolDefinition, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import {
  getSettingsAgentToolCatalog,
  AGENT_WRITABLE_PREFERENCE_IDS,
  InMemorySettingsRepo,
  type SettingDefinitionRecord,
  type SettingValueRecord,
} from "@jini-ai/core/settings";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createFakeClock } from "../../__tests__/support/fake-clock.js";
import { contributeSettingsTools } from "../../features/settings/tool-registrations.js";
import { settingsResetCatalog } from "../../features/settings/reset-tool.js";
import { TOOL_APPROVAL_POLICY } from "../../contracts/headless/index.js";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


/**
 * @file The Settings (SPEC-007) tool-wiring test file — mirrors
 * `tool-registrations.database-recovery.test.ts`/`tool-registrations.plugins.test.ts`'s own shape.
 * Catalog completeness (3 reads + 3 writes vs. 2 excluded bulk/schema writes, and WHY), published contract parity, the risk cross-check, the ADR-021 §2 authorization
 * half (including the cross-principal `settings.user.read` gate), and a multi-tool workflow test.
 *
 * §6 covers `settings_set_ui_preference`, whose whole safety argument is that its blast radius is
 * structural rather than behavioral — so the tests there assert what is UNREACHABLE (an unlisted
 * key, another operator's layer, a non-user scope), not merely what the happy path returns.
 */

// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeSettingsTools() });

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";
const OTHER_PRINCIPAL_ID = "principal-other";
const NOW = "2026-07-29T00:00:00.000Z";

const DEFINITION: SettingDefinitionRecord = {
  settingId: "setting-1",
  version: 1,
  workspaceId: null,
  namespace: "core.presentation",
  key: "site_title",
  ownerKind: "core",
  ownerId: null,
  schema: { type: "string" },
  defaultValue: "Untitled Site",
  scopes: 7,
  secret: false,
  status: "active",
  aliasOfNamespace: null,
  aliasOfKey: null,
  coercionTag: null,
  createdAt: NOW,
  updatedAt: NOW,
};

/**
 * The one real agent-writable preference used by §6, mirroring what
 * `features/settings/ui-tab-definitions.ts` registers for it at boot: a string, defaulting to
 * `"en"`, scoped `user | workspace` (`SCOPE_BIT.user | SCOPE_BIT.workspace` = 6).
 *
 * A real id rather than a synthetic one, because `settings_set_ui_preference`'s allowlist is
 * closed — a made-up key could not be written through it at all, so the test would prove nothing
 * about the path an operator actually exercises.
 */
const LANGUAGE_DEFINITION: SettingDefinitionRecord = {
  ...DEFINITION,
  settingId: "setting-language-locale",
  namespace: "core.language",
  key: "locale",
  schema: { type: "string" },
  defaultValue: "en",
  scopes: 6,
};

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];

  const settingsRepo = new InMemorySettingsRepo({ definitions: [DEFINITION, LANGUAGE_DEFINITION] });

  const deps = {
    workspaceId: WORKSPACE_ID,
    settingsRepo,
    settingsReady: Promise.resolve(),
    // `settings_set_ui_preference` awaits THIS one, not `settingsReady` — its definitions come
    // from `ensureSettingsUiTabDefinitions()`, not the legacy presentation migration.
    settingsUiTabsReady: Promise.resolve(),
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => "id-unused" },
    principalRepo: { findById: async () => null },
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, authorizeCalls, settingsRepo };
}

function executionContext(input: Record<string, unknown> | undefined, principalId: string = PRINCIPAL_ID): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: principalId }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function settingsRegistrations(deps: RegistryDepsWithoutLimiter, includeContentReadCollapse = true): Map<string, ToolRegistration> {
  return new Map(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions, includeContentReadCollapse } }).filter((r) => r.descriptor.id.startsWith("settings_") || r.descriptor.id === "content_read.setting_definition").map((r) => [r.descriptor.id, r]));
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = settingsRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): SettingsAgentToolDefinition {
  const entry = getSettingsAgentToolCatalog().find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

// ---------------------------------------------------------------------------
// 1. Catalog completeness — wired reads vs. declared-but-excluded writes, and excluded tools stay excluded
// ---------------------------------------------------------------------------

test("the settings catalog registers reads and bounded writes, excluding bulk/schema changes", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual(
    [...settingsRegistrations(deps).keys()].sort(),
    ["content_read.setting_definition", "settings_clear_value", "settings_get_effective", "settings_get_raw", "settings_reset", "settings_set_ui_preference", "settings_set_value"],
  );
  assert.equal(getSettingsAgentToolCatalog().length, 8, "sanity: the full settings catalog is 8 entries (6 from the package + the host-wired reset + 1 excluded schema write)");
});

test("settings_reset is wired with a risk class and an approval policy", () => {
  const { deps } = fakeRouteDeps();
  assert.equal(wired(deps, "settings_reset").descriptor.id, "settings_reset");
  assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: "settings_reset", catalogEntry: catalogEntry("settings_reset") }, { contributions: contributions }));
  assert.deepEqual(TOOL_APPROVAL_POLICY.settings_reset, { class: "escalation", confirmation: "plan" });
});

for (const excludedId of ["settings_register_definitions"]) {
  test(`${excludedId} is never registered — refused for lack of a DERIVED_RISK_BY_TOOL_ID classification`, () => {
    const { deps } = fakeRouteDeps();
    assert.equal(settingsRegistrations(deps).has(excludedId), false);
    assert.throws(() => assertRiskMetadataIsWirable({ toolId: excludedId, catalogEntry: catalogEntry(excludedId) }, { contributions: contributions }), /has no entry in DERIVED_RISK_BY_TOOL_ID/);
  });
}

test("schema writes stay unreachable; old generic names are replaced", () => {
  const { deps } = fakeRouteDeps();
  const ids = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } }).map((r) => r.descriptor.id);
  assert.equal(ids.includes("settings_set_value"), true);
  assert.equal(ids.includes("settings_clear_value"), true);
  assert.equal(ids.includes("settings_set"), false);
  assert.equal(ids.includes("settings_clear"), false);
  assert.equal(ids.includes("settings_reset"), true);
  assert.equal(ids.includes("settings_register_definitions"), false);
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired settings registration publishes its catalog contract and visitor settings additions", () => {
  const { deps } = fakeRouteDeps();
  // Compare the source catalog before the host read-id projection; contracts.test.ts checks that projection.
  for (const [id, registration] of settingsRegistrations(deps, false)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.setting_definition") continue;
    // The reset publishes the host's own catalog entry: the package's has no input schema.
    const entry = id === "settings_reset" ? settingsResetCatalog[0]! as SettingsAgentToolDefinition : catalogEntry(id);
    let inputSchema = entry.inputSchema;
    let description = entry.description;
    if (id === "settings_get_effective" || id === "settings_get_raw") {
      description += " For core.site title, an unsaved title is reported as the name the site really shows without one. To undo a title that was not saved before, use settings_clear_value; do not save that name.";
    }
    if (id === "settings_get_effective") {
      description += " Use namespace site.assistant for visitor assistant availability, widget, workspaceId and per-key revisions.";
    }
    if (id === "settings_set_value") {
      const base = inputSchema as { properties: Record<string, unknown> };
      inputSchema = { ...base, properties: {
        ...base.properties, workspaceId: { type: "string" }, expectedRevisionSeq: { type: "integer", minimum: 0 },
      } };
      description += " Saving core.site title changes the browser title, feeds and search results. A theme's own files can hold the site name as plain text, which this does not change: check them, tell the person where the old name still shows, and offer to change it.";
      description += " For site.assistant, first read settings_get_effective. Pass its workspaceId and the key's expectedRevisionSeq from revisions. Set public_enabled (boolean) or widget (react or vanilla).";
    }
    const expected = publishedCatalogDescriptor({ registration, entry: { inputSchema, description } }, { readsCollapsed: false });
    assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema, `${id}'s published schema`);
    assert.equal(registration.descriptor.description, expected.description, `${id}'s published description`);
  }
});

test("requiresConfirmation is unset on every wired settings tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [, registration] of settingsRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for all 3 wired settings tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of settingsRegistrations(deps).keys()) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id === "content_read.setting_definition") continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("the ToolPolicy layer is a pass-through 'allow' for every wired settings registration", () => {
  const { deps } = fakeRouteDeps();
  for (const [toolId, registration] of settingsRegistrations(deps)) {
    const decision = registration.policy.authorize({ principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, tool: registration.descriptor, input: {} });
    assert.equal(decision, "allow", `${toolId}'s ToolPolicy is documented as a pass-through`);
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2)
// ---------------------------------------------------------------------------

const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  "content_read.setting_definition": {},
  settings_get_effective: { namespace: "core.presentation" },
  settings_get_raw: { namespace: "core.presentation", key: "site_title" },
  settings_set_ui_preference: { setting: "core.language.locale", value: "es" },
  settings_set_value: { namespace: "core.presentation", key: "site_title", value: "Changed Site" },
  settings_clear_value: { namespace: "core.presentation", key: "site_title" },
  settings_reset: { namespace: "core.presentation" },
};

const PERMISSION_OF: Record<string, string> = {
  "content_read.setting_definition": "settings.read.definitions",
  settings_get_effective: "settings.read",
  settings_get_raw: "settings.read.raw",
  settings_set_value: "settings.workspace.write",
  settings_clear_value: "settings.workspace.write",
  settings_reset: "settings.reset.workspace",
  // Derived by `write-service.deriveRequiredPermission`, NOT passed by the handler — a user-scoped
  // write that names no target principal is a self-write. That this row matches the catalog
  // entry's declared permission is the assertion that the declaration is honest.
  settings_set_ui_preference: "settings.user.self.write",
};

test("every wired settings tool has a known input fixture", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...settingsRegistrations(deps).keys()].sort(), Object.keys(TOOL_INPUTS).sort());
});

for (const toolId of Object.keys(TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with its catalog's declared permission and the run's principal`, async () => {
    const { deps, authorizeCalls } = fakeRouteDeps();
    authorizeCalls.length = 0;

    await wired(deps, toolId).handler(executionContext(TOOL_INPUTS[toolId]));

    assert.ok(authorizeCalls.length >= 1);
    assert.equal(authorizeCalls[0].principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0].permission, PERMISSION_OF[toolId]);
    assert.equal(authorizeCalls[0].workspaceId, WORKSPACE_ID);
  });

  test(`${toolId}: a denied principal is rejected`, async () => {
    const { deps, settingsRepo } = fakeRouteDeps({ allow: false });
    const revisionsBefore = await settingsRepo.listRevisionsSince({ sinceSeq: 0, limit: 10_000, workspaceId: WORKSPACE_ID });

    await assert.rejects(
      () => wired(deps, toolId).handler(executionContext(TOOL_INPUTS[toolId])),
      (error: unknown) => {
        assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`);
        assert.match((error as Error).message, toolId === "settings_set_value" || toolId === "settings_clear_value" ? /permission .* is required/ : /is not authorized for/);
        assert.ok((error as Error).message.includes(PERMISSION_OF[toolId]));
        return true;
      },
    );
    if (toolId === "settings_set_ui_preference") {
      assert.equal(await settingsRepo.getUserValue({
        workspaceId: WORKSPACE_ID, principalId: PRINCIPAL_ID, settingId: LANGUAGE_DEFINITION.settingId,
      }), null, "a denied write must leave the caller's value absent");
      assert.deepEqual(await settingsRepo.listRevisionsSince({ sinceSeq: 0, limit: 10_000, workspaceId: WORKSPACE_ID }), revisionsBefore);
    }
  });
}

for (const toolId of ["settings_get_effective", "settings_get_raw"]) {
  test(`${toolId}: reading another principal's user layer requires settings.user.read as a SECOND check`, async () => {
    const { deps, authorizeCalls } = fakeRouteDeps();
    authorizeCalls.length = 0;

    await wired(deps, toolId).handler(executionContext({ namespace: "core.presentation", key: "site_title", principalId: OTHER_PRINCIPAL_ID }));

    assert.equal(authorizeCalls.length, 2, "the base read permission, then the cross-principal permission");
    assert.equal(authorizeCalls[0].permission, PERMISSION_OF[toolId]);
    assert.equal(authorizeCalls[1].permission, "settings.user.read");
    assert.equal(authorizeCalls[1].principalId, PRINCIPAL_ID, "the cross-principal check is evaluated against the CALLER, not the target");
  });
}

/**
 * The regression the handoff's §3 asked for, filed against the ROUTE and found to be missing from
 * the TOOL as well. Both read tools default an omitted `principalId` to the caller, because
 * `undefined` does not mean "the caller" to `getEffective` — it means "skip the user layer".
 *
 * This is a positive assertion (the user value is RETURNED), not merely that no error is thrown.
 * The broken version threw nothing: it returned the default layer's value, confidently and wrongly.
 */
for (const toolId of ["settings_get_effective", "settings_get_raw"]) {
  test(`${toolId}: omitting principalId reads the CALLER's own user layer, not the default`, async () => {
    const { deps, settingsRepo } = fakeRouteDeps();
    await settingsRepo.saveUserValue({
      settingId: LANGUAGE_DEFINITION.settingId,
      scope: "user",
      workspaceId: WORKSPACE_ID,
      principalId: PRINCIPAL_ID,
      valueJson: "es",
      state: "set",
      defVersion: 1,
      seq: 1,
      updatedBy: PRINCIPAL_ID,
      updatedAt: NOW,
    } as SettingValueRecord);

    const input = toolId === "settings_get_effective" ? { namespace: "core.language" } : { namespace: "core.language", key: "locale" };
    const result = (await wired(deps, toolId).handler(executionContext(input))) as {
      data?: Array<{ key: string; value: unknown; sourceLayer: string }>;
      user?: unknown;
    };

    if (toolId === "settings_get_effective") {
      const row = result.data?.find((d) => d.key === "locale");
      assert.ok(row, "the language key must be present in the effective read");
      assert.equal(row.value, "es", "the caller's own user-layer value must win over the definition default");
      assert.equal(row.sourceLayer, "user", "and it must be reported as coming from the user layer");
    } else {
      assert.equal(result.user, "es", "the raw read must surface the caller's own user layer");
    }
  });
}

test("settings_get_effective: omitting principalId does NOT trigger the cross-principal permission check", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired(deps, "settings_get_effective").handler(executionContext({ namespace: "core.language" }));

  // Defaulting to the caller must not be mistaken for naming someone else — otherwise every
  // ordinary self-read would demand `settings.user.read`, a grant it has no business needing.
  assert.equal(authorizeCalls.length, 1, "a self-read by default needs only the base read permission");
  assert.equal(authorizeCalls[0].permission, "settings.read");
});

test("settings_get_effective: reading one's OWN principalId does not trigger the cross-principal check", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  await wired(deps, "settings_get_effective").handler(executionContext({ namespace: "core.presentation", principalId: PRINCIPAL_ID }));

  assert.equal(authorizeCalls.length, 1, "a self-read never needs the second, cross-principal permission");
});

for (const toolId of ["settings_get_effective", "settings_get_raw"]) {
  test(`${toolId}: a caller lacking settings.user.read cannot read another principal's layer`, async () => {
    let call = 0;
    const settingsRepo = new InMemorySettingsRepo({ definitions: [DEFINITION] });
    const deps = {
      workspaceId: WORKSPACE_ID,
      settingsRepo,
      settingsReady: Promise.resolve(),
      clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
      idGen: { newId: () => "id-unused" },
      principalRepo: { findById: async () => null },
      // First call (the base read permission) is allowed; the second (cross-principal) is denied.
      authorize: async (params: { permission: string }) => {
        call += 1;
        return params.permission === PERMISSION_OF[toolId] ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
      },
    } as unknown as RegistryDepsWithoutLimiter;

    await assert.rejects(
      () => wired(deps, toolId).handler(executionContext({ namespace: "core.presentation", key: "site_title", principalId: OTHER_PRINCIPAL_ID })),
      /is not authorized for 'settings\.user\.read'/,
    );
    assert.equal(call, 2);
  });
}

// ---------------------------------------------------------------------------
// 6. settings_set_ui_preference — the curated write's structural bounds
// ---------------------------------------------------------------------------

test("settings_set_ui_preference: the published enum is exactly the allowlist, so an unlisted key is not even describable", () => {
  const { deps } = fakeRouteDeps();
  const schema = wired(deps, "settings_set_ui_preference").descriptor.inputSchema as {
    properties: { setting: { enum: string[] } };
  };

  assert.deepEqual([...schema.properties.setting.enum].sort(), [...AGENT_WRITABLE_PREFERENCE_IDS].sort());
  // The point of the enum is which keys it CANNOT name. `core.privacy.*` and
  // `core.instructions.custom` are registered by the same boot call and deliberately withheld.
  for (const withheld of [
    "core.privacy.telemetry.metrics",
    "core.privacy.telemetry.content",
    "core.privacy.decisionAt",
    "core.privacy.installationId",
    "core.instructions.custom",
  ]) {
    assert.equal(schema.properties.setting.enum.includes(withheld), false, `${withheld} must not be agent-writable`);
  }
});

test("settings_set_ui_preference: a key outside the allowlist is refused by the handler even when the schema is bypassed", async () => {
  const { deps, authorizeCalls } = fakeRouteDeps();
  authorizeCalls.length = 0;

  // Calls the handler directly, which is exactly the bypass being defended against: a stale or
  // mis-published descriptor would let this input through the daemon's own enum validation.
  await assert.rejects(
    () => wired(deps, "settings_set_ui_preference").handler(executionContext({ setting: "core.presentation.site_title", value: "pwned" })),
    /is not an agent-writable preference/,
  );
  assert.equal(authorizeCalls.length, 0, "an unlisted key is refused before any authorize() call — it cannot be used to probe grants");
});

test("settings_set_ui_preference: core.site.title stays outside the curated tool; generic writes use the host validator (SPEC-050 REQ-08)", async () => {
  const { deps, authorizeCalls, settingsRepo } = fakeRouteDeps();
  authorizeCalls.length = 0;
  // `workspaceId` is load-bearing: without it the ledger returns only platform-wide revisions.
  const revisionCount = async () => (await settingsRepo.listRevisionsSince({ sinceSeq: 0, limit: 10_000, workspaceId: WORKSPACE_ID })).length;
  const revisionsBefore = await revisionCount();

  // This tool writes through the package's own `set`, not the host's REQ-08 chokepoint, so the
  // allowlist refusal is what keeps both a blank and a valid title off this path.
  for (const value of ["", "Acme Field Notes"]) {
    await assert.rejects(
      () => wired(deps, "settings_set_ui_preference").handler(executionContext({ setting: "core.site.title", value })),
      (err: unknown) => {
        assert.match((err as Error).message, /^'core\.site\.title' is not an agent-writable preference\. Allowed: /);
        return true;
      },
    );
  }
  assert.equal(await revisionCount(), revisionsBefore, "nothing is written");
  assert.equal(authorizeCalls.length, 0);

  // The count above must be able to move: an allowlisted write through the same tool appends one.
  await wired(deps, "settings_set_ui_preference").handler(executionContext({ setting: "core.language.locale", value: "es" }));
  assert.equal(await revisionCount(), revisionsBefore + 1, "the revision count sees this tool's writes");
});

test("settings_set_ui_preference: writes land on the CALLER's own user layer", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();

  const result = (await wired(deps, "settings_set_ui_preference").handler(
    executionContext({ setting: "core.language.locale", value: "es" }),
  )) as { setting: string; value: unknown; scope: string };

  assert.deepEqual({ setting: result.setting, value: result.value, scope: result.scope }, { setting: "core.language.locale", value: "es", scope: "user" });

  const stored = await settingsRepo.getUserValue({
    workspaceId: WORKSPACE_ID,
    principalId: PRINCIPAL_ID,
    settingId: LANGUAGE_DEFINITION.settingId,
  });
  assert.equal(stored?.valueJson, "es", "the value must be readable back from the caller's own user layer");

  const other = await settingsRepo.getUserValue({
    workspaceId: WORKSPACE_ID,
    principalId: OTHER_PRINCIPAL_ID,
    settingId: LANGUAGE_DEFINITION.settingId,
  });
  assert.equal(other, null, "no other principal's layer may be touched");
});

test("settings_set_ui_preference: scalar Classic writes preserve Glass and remain readable as colors", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();
  const classic: SettingDefinitionRecord = {
    ...LANGUAGE_DEFINITION, settingId: "setting-classic-accent", namespace: "core.appearance",
    key: "accentColor", defaultValue: "#2563eb",
  };
  const accents: SettingDefinitionRecord = {
    ...classic, settingId: "setting-admin-theme-accents", key: "adminThemeAccents",
    schema: { type: "json" }, defaultValue: {},
  };
  const themeAccents = { glass: "#123456", removed: "#aabbcc" };
  for (const [definition, valueJson] of [[classic, "#d97706"], [accents, themeAccents]] as const) {
    await settingsRepo.saveDefinition(definition);
    await settingsRepo.saveUserValue({
      settingId: definition.settingId, scope: "user", workspaceId: WORKSPACE_ID,
      principalId: PRINCIPAL_ID, valueJson, state: "set", defVersion: 1, seq: 1,
      updatedBy: PRINCIPAL_ID, updatedAt: NOW, originPluginId: null,
    });
  }
  const read = async () => (await wired(deps, "settings_get_effective").handler(
    executionContext({ namespace: "core.appearance" }),
  )) as { data: Array<{ key: string; value: unknown }> };
  assert.equal((await read()).data.find(({ key }) => key === "accentColor")?.value, "#d97706");
  await wired(deps, "settings_set_ui_preference").handler(executionContext({
    setting: "core.appearance.accentColor", value: "#abcdef",
  }));
  const loaded = await read();
  assert.equal(loaded.data.find(({ key }) => key === "accentColor")?.value, "#abcdef");
  assert.deepEqual(loaded.data.find(({ key }) => key === "adminThemeAccents")?.value, themeAccents);
});

test("settings_set_ui_preference: input naming another principal or a wider scope is ignored, not honored", async () => {
  const { deps, authorizeCalls, settingsRepo } = fakeRouteDeps();
  authorizeCalls.length = 0;

  // `additionalProperties: false` means a real caller could not send these at all. Asserting the
  // handler ignores them anyway is what makes the guarantee structural: it holds even if the
  // schema stops being enforced.
  await wired(deps, "settings_set_ui_preference").handler(
    executionContext({ setting: "core.language.locale", value: "es", principalId: OTHER_PRINCIPAL_ID, scope: "global" }),
  );

  assert.equal(authorizeCalls[0].permission, "settings.user.self.write", "a smuggled principalId must not escalate to settings.user.write");

  const other = await settingsRepo.getUserValue({
    workspaceId: WORKSPACE_ID,
    principalId: OTHER_PRINCIPAL_ID,
    settingId: LANGUAGE_DEFINITION.settingId,
  });
  assert.equal(other, null, "the smuggled principalId must not have been used as the write target");
  assert.equal(
    await settingsRepo.getGlobalValue(LANGUAGE_DEFINITION.settingId),
    null,
    "the smuggled scope must not have widened the write beyond the user layer",
  );
});

test("settings_set_ui_preference: a value of the wrong shape is rejected and nothing is written", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();

  await assert.rejects(
    () => wired(deps, "settings_set_ui_preference").handler(executionContext({ setting: "core.language.locale", value: 42 })),
    // The ledger's registered schema is the validator; the tool republishes its own schema on the
    // rejection so a model can correct in one turn.
    /does not match the definition schema/,
  );

  const stored = await settingsRepo.getUserValue({
    workspaceId: WORKSPACE_ID,
    principalId: PRINCIPAL_ID,
    settingId: LANGUAGE_DEFINITION.settingId,
  });
  assert.equal(stored, null, "a rejected value must leave no row behind");
});

test("settings_set_ui_preference: `false` is a settable value, not a missing one", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();
  const booleanDefinition: SettingDefinitionRecord = {
    ...LANGUAGE_DEFINITION,
    settingId: "setting-sound-enabled",
    namespace: "core.notifications",
    key: "soundEnabled",
    schema: { type: "boolean" },
    defaultValue: true,
  };
  await settingsRepo.saveDefinition(booleanDefinition);

  await wired(deps, "settings_set_ui_preference").handler(executionContext({ setting: "core.notifications.soundEnabled", value: false }));

  const stored = await settingsRepo.getUserValue({ workspaceId: WORKSPACE_ID, principalId: PRINCIPAL_ID, settingId: booleanDefinition.settingId });
  assert.equal(stored?.valueJson, false, "a falsy-but-legal value must be stored, not treated as absent");
});

test("settings_set_ui_preference: the write is recorded in the revision ledger, attributed to the caller", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();

  const result = (await wired(deps, "settings_set_ui_preference").handler(
    executionContext({ setting: "core.language.locale", value: "es" }),
  )) as { revisionSeq: number };

  const revisions = await settingsRepo.listRevisions({ settingId: LANGUAGE_DEFINITION.settingId });
  const revision = revisions.find((r) => r.seq === result.revisionSeq);
  assert.ok(revision, "the returned revisionSeq must name a real ledger entry");
  assert.equal(revision.op, "set");
  assert.equal(revision.actor, PRINCIPAL_ID, "an agent-driven change is attributed to the human principal the run carries");
  assert.equal(revision.afterJson, "es");
});

// ---------------------------------------------------------------------------
// 5. Multi-tool workflow
// ---------------------------------------------------------------------------

test("workflow: list definitions, get the effective value for the namespace one of them belongs to, get its raw per-layer breakdown", async () => {
  const { deps, settingsRepo } = fakeRouteDeps();
  await settingsRepo.saveGlobalValue({
    settingId: DEFINITION.settingId,
    scope: "global",
    workspaceId: null,
    principalId: null,
    valueJson: "My Real Site",
    state: "set",
    defVersion: 1,
    seq: 1,
    updatedBy: "seed",
    updatedAt: NOW,
  } as SettingValueRecord);

  // Step 1: list — learn which definitions exist.
  const listed = (await wired(deps, "content_read.setting_definition").handler(executionContext({}))) as {
    data: Array<{ namespace: string; key: string }>;
  };
  const target = listed.data.find((d) => d.key === DEFINITION.key);
  assert.ok(target, "the fixture definition must appear in the listing");

  // Step 2: get the effective value for that namespace, using the namespace step 1 returned.
  const effective = (await wired(deps, "settings_get_effective").handler(executionContext({ namespace: target.namespace }))) as {
    data: Array<{ key: string; value: unknown; sourceLayer: string }>;
  };
  const effectiveRow = effective.data.find((d) => d.key === target.key);
  assert.ok(effectiveRow);
  assert.equal(effectiveRow.value, "My Real Site");
  assert.equal(effectiveRow.sourceLayer, "global");

  // Step 3: get the raw per-layer breakdown for the exact namespace+key steps 1/2 handed forward.
  const raw = (await wired(deps, "settings_get_raw").handler(executionContext({ namespace: target.namespace, key: target.key }))) as {
    global: unknown;
    workspace: unknown;
    user: unknown;
    default: unknown;
  };
  assert.equal(raw.global, "My Real Site", "the global value set directly in the repo must be visible through the raw read");
  assert.equal(raw.workspace, null);
  assert.equal(raw.user, null);
  assert.equal(raw.default, DEFINITION.defaultValue);
});

/** A stored workspace language plus the reset tool bound to a real exchange store that answers with `decision`. */
async function resetFixture() {
  const { deps, settingsRepo } = fakeRouteDeps();
  await settingsRepo.saveWorkspaceValue({
    settingId: LANGUAGE_DEFINITION.settingId, workspaceId: WORKSPACE_ID, valueJson: "es", state: "set",
    defVersion: 1, seq: 1, updatedBy: PRINCIPAL_ID, updatedAt: NOW,
  } as SettingValueRecord);
  const surfaces = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createFakeClock({ startIso: NOW }), idGenerator: { newId: () => "exchange-reset" }, defaultChannel: "mcp-ui" });
  const registration = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), {
    surfaces: { surfaceExchanges: surfaces }, options: { contributions },
  }).find((r) => r.descriptor.id === "settings_reset")!;
  const cards: string[] = [];
  const answer = (decision: "confirm" | "cancel") => registration.handler(executionContext({ namespace: "core.language" }), {
    emitSurface: async (surface: unknown) => {
      cards.push(JSON.stringify(surface));
      setImmediate(() => { surfaces.deliver({ exchangeId: "exchange-reset", principalId: PRINCIPAL_ID, params: { decision } }, { toolId: "settings_reset" }); });
    },
  });
  const stored = async () => (await settingsRepo.getWorkspaceValue({ workspaceId: WORKSPACE_ID, settingId: LANGUAGE_DEFINITION.settingId }))?.state;
  return { registration, answer, cards, stored };
}

test("settings_reset: without a way to show the card, nothing is reset", async () => {
  const f = await resetFixture();
  await assert.rejects(Promise.resolve(f.registration.handler(executionContext({ namespace: "core.language" }))), /SETTINGS_RESET_NO_CONFIRMATION_CHANNEL/);
  assert.equal(await f.stored(), "set");
});

test("settings_reset: cancelling the card keeps the saved value", async () => {
  const f = await resetFixture();
  const result = await f.answer("cancel") as { reset: boolean };
  assert.equal(result.reset, false);
  assert.equal(await f.stored(), "set");
});

test("settings_reset: the card names the setting that loses its value, and confirming clears it", async () => {
  const f = await resetFixture();
  const result = await f.answer("confirm");
  assert.equal(f.cards.length, 1);
  assert.match(f.cards[0]!, /Admin language/);
  // The card is for a person: neither the group nor the setting shows its ledger name.
  assert.doesNotMatch(f.cards[0]!, /core\.language|\blocale\b/);
  assert.deepEqual(result, { reset: true, namespace: "core.language", scope: "workspace", clearedKeys: ["locale"], clearedCount: 1 });
  assert.notEqual(await f.stored(), "set");
});

test("settings_reset: a group holding a setting the assistant may not clear is refused whole", async () => {
  const { deps } = fakeRouteDeps();
  const consent: SettingDefinitionRecord = { ...LANGUAGE_DEFINITION, settingId: "setting-consent", namespace: "core.consent", key: "banner" };
  const settingsRepo = new InMemorySettingsRepo({ definitions: [consent] });
  (deps as unknown as { settingsRepo: unknown }).settingsRepo = settingsRepo;
  await settingsRepo.saveWorkspaceValue({
    settingId: consent.settingId, workspaceId: WORKSPACE_ID, valueJson: "on", state: "set",
    defVersion: 1, seq: 1, updatedBy: PRINCIPAL_ID, updatedAt: NOW,
  } as SettingValueRecord);
  await assert.rejects(Promise.resolve(wired(deps, "settings_reset").handler(executionContext({ namespace: "core.consent" }))), /Nothing was changed/);
  assert.equal((await settingsRepo.getWorkspaceValue({ workspaceId: WORKSPACE_ID, settingId: consent.settingId }))?.state, "set");
});
