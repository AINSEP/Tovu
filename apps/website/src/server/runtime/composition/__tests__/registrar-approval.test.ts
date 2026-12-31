import assert from "node:assert/strict";
import test from "node:test";
import { providerOk } from "@jini-ai/core/provider-registry";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import type { DnsRegistrarConnection } from "@jini-ai/devops/dns";
import { context, fakeAuthoritative } from "#src/features/domain-dns/__tests__/dns-fakes";
import { buildDomainDnsContribution } from "../dns-change-deps.js";

const domain = "example.com";
const nameservers = ["ns1.new.example.com", "ns2.new.example.com"];
const toolId = "dns_replace_nameservers";

function fixture({ connected = true } = {}) {
  const resolver = fakeAuthoritative({ zones: { [domain]: nameservers } });
  const writes: unknown[] = [];
  const permissions: string[] = [];
  const connection: DnsRegistrarConnection = { context, registrar: {
    id: "fixture", label: "Fixture Registrar",
    getNameservers: async () => providerOk({ value: ["ns1.old.example.com", "ns2.old.example.com"] }),
    setNameservers: async (_, change) => { writes.push(change); return providerOk({ value: null }); },
  } };
  const contribution = buildDomainDnsContribution({
    bundledPluginsRoot: "fixture", createHttpClient: () => ({ send: async () => assert.fail("unexpected network request") }),
  }, { resolver });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
  const registrations = contribution.build({
    workspaceId: "ws",
    authorize: async ({ permission }: { permission: string }) => { permissions.push(permission); return { allowed: true, reason: "matched" }; },
    registrarFor: async (input: { domain: string }) => { assert.equal(input.domain, domain); return connected ? connection : null; },
  } as never, { surfaceExchanges });
  const tool = registrations.find(item => item.descriptor.id === toolId);
  assert.ok(tool, "the host must register the nameserver tool");
  return { tool, surfaceExchanges, writes, permissions, connection };
}

for (const decision of ["cancel", "confirm"]) test(`registrar preview and ${decision} use the saved connection only after permission`, async () => {
  const { tool, surfaceExchanges, writes, permissions } = fixture();
  let cards = 0;
  await tool.handler({ input: { domain, nameservers }, executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal }, {
    emitSurface: async surface => {
      cards++;
      assert.deepEqual(writes, []);
      const preview = JSON.stringify(surface);
      for (const word of ["Fixture Registrar", "ns1.old.example.com", ...nameservers]) assert.ok(preview.includes(word), word);
      surfaceExchanges.deliver({ exchangeId: "exchange", principalId: "owner", params: { decision } }, { toolId });
    },
  });
  assert.equal(cards, 1);
  assert.deepEqual(writes, decision === "confirm" ? [{ domain, nameservers }] : []);
  assert.deepEqual(permissions, Array(decision === "confirm" ? 2 : 1).fill("deployments.publish"));
});

test("a registrar without a connection gives manual steps without asking for approval", async () => {
  const { tool, writes } = fixture({ connected: false });
  const result = await tool.handler({ input: { domain, nameservers }, executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal }, {
    emitSurface: async () => assert.fail("manual instructions do not need a card"),
  }) as { status: string; steps: unknown };
  assert.equal(result.status, "not_supported");
  for (const name of nameservers) assert.ok(JSON.stringify(result.steps).includes(name));
  assert.deepEqual(writes, []);
});

test("approval cannot overwrite a change made while the card was open", async () => {
  const { tool, surfaceExchanges, writes, connection } = fixture();
  const result = await tool.handler({ input: { domain, nameservers }, executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal }, {
    emitSurface: async () => {
      connection.registrar.getNameservers = async () => providerOk({ value: ["ns1.other.example.com", "ns2.other.example.com"] });
      surfaceExchanges.deliver({ exchangeId: "exchange", principalId: "owner", params: { decision: "confirm" } }, { toolId });
    },
  }) as { status: string };
  assert.equal(result.status, "stale");
  assert.deepEqual(writes, []);
});
