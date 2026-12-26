import assert from "node:assert/strict";
import test from "node:test";

import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";

import { EXECUTION_PROVIDER_KEYS_KEY, EXECUTION_PROVIDER_KEYS_NAMESPACE } from "@tovu/contracts/execution-provider-keys";
import { createStoredExecutionCredentialPort } from "#src/assistant/byok-credential";
import { readSeparateProviderKeys } from "#src/server/inbound/admin-http/routes/assistant/provider-key-preference";
import { getExecutionCredential, setExecutionCredential } from "#src/assistant/execution-credential-store";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import type { DerivedToolContributor, ToolContributor } from "#src/assistant/index";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { createRouteDeps } from "../app.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";

/**
 * @file A BYOK token limit changed through the assistant's settings tools must also change on the
 * saved key, which is what a turn reads. Real composition, real catalog, real stores.
 */

test("the assistant's settings tools carry a token limit change to the saved key, never creating one", async () => {
  const deps = createRouteDeps();
  // Finish all boot-time settings writes first: the in-memory store refuses a second overlapping transaction.
  await Promise.all([deps.identityReady, deps.siteTitleReady, deps.siteConsentReady]);
  const principalId = await deps.ownerPrincipalId;
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  // One fixed exchange id: the cards are answered one at a time, so it is never open twice.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange-1" }, defaultChannel: "mcp-ui" });
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }),
    { surfaces: { surfaceExchanges }, options: { contributions } });

  const scope = { workspaceId: deps.workspaceId, principalId };
  const writeDeps = { repo: deps.adminExecutionCredentialRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock };
  const limit = async () => (await getExecutionCredential(writeDeps, scope)).maxTokens;
  const call = async (toolId: string, extra: Record<string, unknown>) => {
    const registration = registrations.find((candidate) => candidate.descriptor.id === toolId);
    assert.ok(registration, `expected '${toolId}' to be wired`);
    await registration.handler({ executionId: "exec-1", principal: { id: principalId }, run: { id: "run-1" }, signal: new AbortController().signal,
      input: { namespace: "core.execution", key: "byok.maxTokens", ...extra } },
    // The owner's "Confirm change" on the card, for the writes that raise one.
    { emitSurface: async () => { surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params: { decision: "confirm" } }, { toolId }); } });
  };

  await call("settings_set_value", { value: 1024 });
  assert.equal((await getExecutionCredential(writeDeps, scope)).updatedAt, null, "no saved row is created");

  await setExecutionCredential(writeDeps, { ...scope, model: "saved-model" });
  await call("settings_set_value", { value: 2048 });
  assert.equal(await limit(), 2048, "a saved row with no limit receives one");
  await call("settings_set_value", { value: 512 });
  assert.equal(await limit(), 512);
  await call("settings_set_value", { value: 0 });
  assert.equal(await limit(), null);

  await setExecutionCredential(writeDeps, { ...scope, maxTokens: 4096 });
  await call("settings_clear_value", {});
  assert.equal(await limit(), null);

  const first = { ...scope, providerId: "first", protocol: "openai", baseUrl: "https://first.example.test", model: "first" };
  const second = { ...scope, providerId: "second", protocol: "anthropic", baseUrl: "https://second.example.test", model: "second" };
  await setExecutionCredential(writeDeps, { ...first, apiKey: "first-fixture-key" });
  await setExecutionCredential(writeDeps, { ...second, apiKey: "second-fixture-key" });
  const separateProviderKeys = () => readSeparateProviderKeys({ deps, principalId });
  const port = createStoredExecutionCredentialPort({ ...writeDeps, separateProviderKeys });
  const runForFirstEndpoint = () => port.resolve({ ...scope, requestBody: { baseUrl: first.baseUrl } });
  assert.equal(await separateProviderKeys(), true);
  assert.equal((await runForFirstEndpoint())?.model, first.model);

  const setting = { namespace: EXECUTION_PROVIDER_KEYS_NAMESPACE, key: EXECUTION_PROVIDER_KEYS_KEY, scope: "user" };
  await call("settings_set_value", { ...setting, value: false });
  assert.equal(await separateProviderKeys(), false);
  assert.equal((await runForFirstEndpoint())?.model, second.model);
  await call("settings_set_value", { ...setting, value: true });
  assert.equal(await separateProviderKeys(), true);
  assert.equal((await runForFirstEndpoint())?.model, first.model);
  assert.equal((await getExecutionCredential(writeDeps, second)).isSet, true);
});
