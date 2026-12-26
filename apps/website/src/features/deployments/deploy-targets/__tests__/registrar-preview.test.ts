import assert from "node:assert/strict";
import test from "node:test";
import { createDeployHostKit } from "../host-kit-binding.js";
import { withRegistrarInstructions } from "../registrar-preview.js";

const zoneUrl = `https://api.cloudflare.com/client/v4/zones/${"a".repeat(32)}`;
const names = ["ns1.dns.example", "ns2.dns.example"];
const config = { target: "example-host", customDomain: "www.example.com" };
const domain = { inventoryStatus: "unknown" as const, changes: [], hostnames: [], message: "Complete nameserver setup." };

test("a pending zone returns its assigned nameservers from the same read-only preview", async () => {
  const methods: string[] = [];
  const kit = createDeployHostKit({ fetchFn: async (_url, init) => {
    methods.push(init?.method ?? "");
    return Response.json({ success: true, result: { name: "example.com", name_servers: names, account: { id: "owner" }, type: "full", status: "pending" } });
  } });
  const preview = withRegistrarInstructions({ preview: async ({ kit: port }) => {
    const response = await port.fetch(zoneUrl, { method: "GET" }, { timeoutMs: 1000 });
    assert.equal((await response.json()).result.status, "pending");
    return { resourceName: "fixture", targetId: "example-host", hostingChanges: [], domains: domain };
  } });
  const result = await preview({ projectName: "fixture", credential: { token: "fixture", accountId: "owner" }, kit, config });
  assert.deepEqual(methods, ["GET"]);
  assert.deepEqual(result.domains?.changes, []);
  assert.deepEqual(Reflect.get(result.domains ?? {}, "registrarInstructions"), {
    delegation: { domain: "example.com", nameservers: names, where: "registrar-nameservers", next: "save-wait-preview" },
    attachFirst: undefined, records: [], managedRecords: [], next: "save-wait-preview",
  });
  const mismatch = await preview({ projectName: "fixture", credential: { token: "fixture", accountId: "different" }, kit, config });
  assert.equal(mismatch.domains, domain);
});

test("the preview passes the external DNS record values and the attachment step through together", async () => {
  const domains = { ...domain, inventoryStatus: "complete" as const, dnsMode: "external", status: "not-attached",
    registrarRecords: [
      { type: "CNAME", name: "www.example.com", value: "fixture.host.example" },
      { type: "TXT", name: "_verify.www.example.com", value: "verification-value" },
    ] };
  const preview = withRegistrarInstructions({ preview: async () => ({
    resourceName: "fixture", targetId: "example-host", hostingChanges: [], domains,
  }) });
  const result = await preview({ projectName: "fixture", credential: { token: "fixture" }, kit: createDeployHostKit(), config });
  assert.deepEqual(Reflect.get(result.domains ?? {}, "registrarInstructions"), {
    delegation: undefined, attachFirst: { hostname: "www.example.com", projectName: "fixture", where: "hosting-dashboard" },
    records: domains.registrarRecords.map(record => ({ ...record, where: "dns-records" })), managedRecords: [], next: "save-wait-preview",
  });
});

test("managed record cutover lists the current and replacement values for review", async () => {
  const changes = [{ method: "DELETE", path: "/zones/id/dns_records/old",
    before: { type: "A", name: "www.example.com", content: "192.0.2.1" } },
  { method: "POST", path: "/zones/id/dns_records",
    body: { type: "CNAME", name: "www.example.com", content: "fixture.host.example" } }];
  const preview = withRegistrarInstructions({ preview: async () => ({
    resourceName: "fixture", targetId: "example-host", hostingChanges: [], domains: { ...domain, inventoryStatus: "complete", changes },
  }) });
  const result = await preview({ projectName: "fixture", credential: { token: "fixture" }, kit: createDeployHostKit(), config });
  assert.equal(result.domains?.changes, changes);
  assert.deepEqual(Reflect.get(result.domains ?? {}, "registrarInstructions").managedRecords, [
    { action: "remove", type: "A", name: "www.example.com", value: "192.0.2.1", where: "hosting-dns" },
    { action: "add", type: "CNAME", name: "www.example.com", value: "fixture.host.example", where: "hosting-dns" },
  ]);
});
