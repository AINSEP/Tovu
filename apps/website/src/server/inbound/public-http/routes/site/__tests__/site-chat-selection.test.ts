/** wcmp: real site settings resolved for public pages and static exports. */
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { setPublicAssistantSettings, setSiteAssistantCredential } from "#src/assistant/index";
import { resolveSiteAssistantWidgetForRequest } from "../pages/render-context/widgets.js";
import type { Request } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { set as setLedgerValue } from "@jini-ai/core/settings";

test("wcmp: page selection reads the site choice, retains off, and leaves static exports widget-free", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.siteTitleReady;
  // Consent registers settings on its own boot branch; finish it before test writes begin.
  await deps.siteConsentReady;
  const callerPrincipalId = await deps.ownerPrincipalId;
  // Boot registers every settings namespace's definitions in its own transaction on the one settings
  // repo; the in-memory repo is not reentrant, so wait for them as the settings routes do before writing.
  await Promise.all([deps.settingsReady, deps.seoReady, deps.assistantSettingsReady, deps.commentsSettingsReady,
    deps.executionSettingsReady, deps.settingsUiTabsReady, deps.analyticsSettingsReady]);
  await setSiteAssistantCredential({ repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
  { workspaceId: deps.workspaceId, apiKey: "visitorai-test-key", model: "saved-model" });
  const writer = {
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: deps.set, clock: deps.clock,
    ids: deps.idGen, authorize: async () => ({ allowed: true, reason: "test_grant" }), principals: deps.principalRepo,
  };
  const request = { header: () => undefined };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId, patch: { publicEnabled: true } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), "react");
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId, patch: { widget: "vanilla" } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), "vanilla");
  function exportedHeader(name: "set-cookie"): string[] | undefined;
  function exportedHeader(name: string): string | undefined;
  function exportedHeader(name: string): string | string[] | undefined {
    return name === "x-tovu-static-export" ? "1" : undefined;
  }
  const exported = { header: exportedHeader };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request: exported, deps }), false);
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId, patch: { publicEnabled: false } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
});

test("an enabled public assistant with no saved credential does not emit a broken widget", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  await deps.siteTitleReady;
  await deps.assistantSettingsReady;
  await Promise.all([deps.settingsReady, deps.seoReady, deps.commentsSettingsReady, deps.siteConsentReady,
    deps.executionSettingsReady, deps.settingsUiTabsReady, deps.analyticsSettingsReady]);
  // Reproduce an imported/stale enabled flag. The host writer correctly refuses enabling without a key.
  const writer = {
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: setLedgerValue, clock: deps.clock,
    ids: deps.idGen, authorize: async () => ({ allowed: true, reason: "test_grant" }), principals: deps.principalRepo,
  };
  await setPublicAssistantSettings(writer, { workspaceId: deps.workspaceId, callerPrincipalId: "user-local", patch: { publicEnabled: true, widget: "vanilla" } });
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request: { header: () => undefined }, deps }), false);
});

test("static export suppresses the assistant before accessing its readiness or settings ports", async () => {
  const deps = portFake<RouteDeps>({
    get assistantSettingsReady(): Promise<void> { return assert.fail("static output never waits for assistant readiness"); },
  });
  const request = { header: ((name: string) => name === "x-tovu-static-export" ? "1" : undefined) as Request["header"] };
  assert.equal(await resolveSiteAssistantWidgetForRequest({ request, deps }), false);
});
