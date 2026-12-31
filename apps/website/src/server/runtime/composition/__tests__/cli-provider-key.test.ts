import { assistantVaultRepo } from "#src/assistant/assistant-vault";
import assert from "node:assert/strict";
import test from "node:test";

import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import type { DerivedToolContributor, ToolContributor } from "#src/assistant/index";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { createRouteDeps } from "../app.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
async function fixture() {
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
  async function call(toolId: string, input: Record<string, unknown>, params?: Record<string, string>) {
    const tool = registrations.find(item => item.descriptor.id === toolId);
    assert.ok(tool);
    let cards = 0;
    const transcript: unknown[] = [];
    const result = await tool.handler({ executionId: "exec", principal: { id: principalId }, run: { id: "run" },
      signal: new AbortController().signal, input }, { emitSurface: async surface => {
      transcript.push(surface);
      if (cards++ === 0 && params) {
        assert.deepEqual(surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params }, { toolId }), { ok: true });
      }
    } });
    if (params) assert.ok(cards > 0);
    else assert.equal(cards, 0);
    if (params?.key) assert.ok(!JSON.stringify([result, transcript]).includes(params.key));
    return result;
  }
  const save = (key: string) => call("credential_save", { kind: "cli-provider-key", target: "opencode/openai" }, { key });
  return { save, deps, principalId, call };
}

test("the card seals a personal CLI key independently of API mode and refuses multiline keys", async () => {
  const { deps, principalId, save } = await fixture();
  const key = "made-up-cli-key";
  assert.deepEqual(await save(key), { saved: true, agentId: "opencode", providerId: "openai" });
  const repo = assistantVaultRepo({ repo: deps.adminExecutionCredentialRepo });
  const scope = { workspaceId: deps.workspaceId, principalId, kind: "personal-execution" as const };
  const rows = await repo.list({ ...scope, ownerKey: "cli-provider-key/opencode" });
  assert.equal(rows.length, 1);
  assert.ok(rows[0]?.sealed);
  assert.ok(!JSON.stringify(rows).includes(key));
  assert.deepEqual(await repo.list({ ...scope, ownerKey: "tovu" }), []);
  assert.deepEqual(await save("invalid\nmade-up-cli-key"), { saved: false, reason: "error", message: "That is not a usable key. Paste it on one line." });
  assert.deepEqual(await repo.list({ ...scope, ownerKey: "cli-provider-key/opencode" }), rows);
});

test("only the matching CLI and principal receive the current key on launch", async () => {
  const { deps, principalId, save } = await fixture();
  const { cliCredentialEnv } = await import("#src/assistant/cli-provider-keys");
  const env = (agentId: string, owner = principalId) => cliCredentialEnv(deps, { agentId, principalId: owner });
  assert.deepEqual(await env("opencode"), {});
  await save("first-fake-key");
  assert.deepEqual(await env("opencode"), { OPENAI_API_KEY: "first-fake-key" });
  assert.deepEqual(await env("opencode-acp"), {});
  assert.deepEqual(await env("codex"), {});
  assert.deepEqual(await env("opencode", "someone-else"), {});
  await save("replacement-fake-key");
  assert.deepEqual(await env("opencode"), { OPENAI_API_KEY: "replacement-fake-key" });
});

test("key status lists CLI providers without opening a secret and removal requires the existing delete card", async () => {
  const { save, call } = await fixture();
  const agentId = "opencode";
  const status = async () => {
    const result = await call("assistant_get_key_status", { agentId, query: "openai" });
    assert.ok(!JSON.stringify(result).includes("fake-personal-key"));
    return (result as { providers: { providerId: string; saved: boolean }[] }).providers.find(p => p.providerId === "openai")?.saved;
  };
  assert.equal(await status(), false);
  await save("fake-personal-key");
  assert.equal(await status(), true);
  const clear = (decision: string) => call("assistant_clear_execution_credential", { agentId, providerId: "openai" }, { decision });
  await clear("cancel");
  assert.equal(await status(), true);
  assert.deepEqual(await clear("confirm"), { saved: false });
  assert.equal(await status(), false);
});
