/** wcmp: real site settings resolved for public pages and static exports. */
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { set as ledgerSet } from "@jini-ai/core/settings";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { setPublicAssistantSettings, setSiteAssistantCredential } from "#src/assistant/index";
import { resolveSiteAssistantWidgetForRequest } from "../pages/render-context/widgets.js";
import type { RouteDeps } from "#src/server/routes/types";

test("wcmp: page selection reads the site choice, retains off, and leaves static exports widget-free", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.siteTitleReady;
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
  { workspaceId: deps.workspaceId, apiKey: "visitorai-test-key", model: "saved-model" });
  const writer = {
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: deps.set, clock: deps.clock,
    ids: deps.idGen, authorize: async () => ({ allowed: true, reason: "test_grant" }), principals: deps.principalRepo,
  };
  const request = { header: () => undefined };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId: "user-local", patch: { publicEnabled: true } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), "react");
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId: "user-local", patch: { widget: "vanilla" } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), "vanilla");
  function exportedHeader(name: "set-cookie"): string[] | undefined;
  function exportedHeader(name: string): string | undefined;
  function exportedHeader(name: string): string | string[] | undefined {
    return name === "x-tovu-static-export" ? "1" : undefined;
  }
  const exported = { header: exportedHeader };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request: exported, deps }), false);
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId: "user-local", patch: { publicEnabled: false } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
});

/** Boot keeps writing settings after assistantSettingsReady (later registration links and the other
 *  boot chains); the in-memory repo is not reentrant, so a test write waits for every boot chain. */
async function bootSettled(deps: ReturnType<typeof createRouteDeps>, _optional = {}): Promise<void> {
  await Promise.all([deps.analyticsSettingsReady, deps.siteConsentReady, deps.newsletterReady, deps.commentsReady, deps.pluginRuntimeReady]);
}

test("public widget selection rechecks missing keys, missing models and later key removal", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.siteTitleReady;
  await bootSettled(deps);
  // deps.set refuses enabling the visitor assistant without a usable key and model; the raw ledger
  // write stores an already-enabled flag (as when the key is later removed), so the read-time recheck
  // is what decides the widget.
  const writer = {
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: ledgerSet, clock: deps.clock,
    ids: deps.idGen, authorize: async () => ({ allowed: true, reason: "test_grant" }), principals: deps.principalRepo,
  };
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId: "user-local",
    patch: { publicEnabled: true, widget: "vanilla" } });
  const request = { header: () => undefined };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);

  const credentials = { repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock };
  await setSiteAssistantCredential(credentials, { workspaceId: deps.workspaceId, apiKey: "widget-readiness-key" });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
  await setSiteAssistantCredential(credentials, { workspaceId: deps.workspaceId, model: "saved-model" });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), "vanilla");

  await deps.siteAssistantCredentialRepo.clearKey({ workspaceId: deps.workspaceId, updatedAt: deps.clock.nowIso() });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
});

test("public widget selection waits for assistant settings readiness before reading settings", async t => {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.siteTitleReady;
  await bootSettled(deps);
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
  { workspaceId: deps.workspaceId, apiKey: "widget-ready-key", model: "saved-model" });
  await setPublicAssistantSettings({ settingsRepo: deps.settingsRepo, getEffective: deps.getEffective,
    set: deps.set, clock: deps.clock, ids: deps.idGen,
    authorize: async () => ({ allowed: true, reason: "test_grant" }), principals: deps.principalRepo },
  { workspaceId: deps.workspaceId, callerPrincipalId: "user-local", patch: { publicEnabled: true, widget: "vanilla" } });
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  t.after(release);
  let readinessReads = 0;
  const reads = t.mock.fn(deps.getEffective);
  const waitingDeps: RouteDeps = { ...deps, getEffective: reads,
    get assistantSettingsReady() { readinessReads += 1; return ready; } };
  const selection = resolveSiteAssistantWidgetForRequest({ request: { header: () => undefined }, deps: waitingDeps });
  // Inspect while the injected readiness promise is pending; no scheduling delay is needed.
  assert.equal(readinessReads, 1);
  assert.equal(reads.mock.callCount(), 0);
  release();
  assert.equal(await selection, "vanilla");
});
