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

async function delegationFor(zoneExtra: Record<string, unknown>) {
  const kit = createDeployHostKit({ fetchFn: async () => Response.json({ success: true, result: {
    name: "example.com", name_servers: names, account: { id: "owner" }, type: "full", status: "pending", ...zoneExtra,
  } }) });
  const preview = withRegistrarInstructions({ preview: async ({ kit: port }) => {
    await port.fetch(zoneUrl, { method: "GET" }, { timeoutMs: 1000 });
    return { resourceName: "fixture", targetId: "example-host", hostingChanges: [], domains: domain };
  } });
  const result = await preview({ projectName: "fixture", credential: { token: "fixture", accountId: "owner" }, kit, config });
  return Reflect.get(result.domains ?? {}, "registrarInstructions").delegation;
}

test("a pending zone also reports the previous nameservers and registrar when the provider gives them", async () => {
  const delegation = await delegationFor({ original_name_servers: ["ns1.old.example", "NS2.old.example"], original_registrar: "  Example Registrar  " });
  assert.deepEqual(delegation, {
    domain: "example.com", nameservers: names, previousNameservers: ["ns1.old.example", "NS2.old.example"],
    registrar: "Example Registrar", where: "registrar-nameservers", next: "save-wait-preview",
  });
});

test("missing, null or empty previous values leave the delegation exactly as before", async () => {
  const plain = { domain: "example.com", nameservers: names, where: "registrar-nameservers", next: "save-wait-preview" };
  assert.deepEqual(await delegationFor({}), plain);
  assert.deepEqual(await delegationFor({ original_name_servers: null, original_registrar: null }), plain);
  assert.deepEqual(await delegationFor({ original_name_servers: [], original_registrar: "" }), plain);
});

test("a previous nameserver that is also assigned is never listed to remove", async () => {
  const overlap = await delegationFor({ original_name_servers: ["NS1.DNS.EXAMPLE", "ns9.old.example", "ns9.old.example"] });
  assert.deepEqual(overlap.previousNameservers, ["ns9.old.example"]);
  // Known but nothing left to remove stays an empty list, so the panel does not claim the servers are unknown.
  const same = await delegationFor({ original_name_servers: ["ns1.dns.example", "ns2.dns.example"], original_registrar: "Example Registrar" });
  assert.deepEqual(same.previousNameservers, []);
  assert.equal(same.registrar, "Example Registrar");
});

test("malformed previous values are dropped, and the registrar is trimmed display text with a length cap", async () => {
  const badList = [["ns1.old.example", "not a host name"], [], "ns1.old.example", [42], Array.from({ length: 21 }, (_, index) => `ns${index}.old.example`)];
  for (const original_name_servers of badList) {
    const delegation = await delegationFor({ original_name_servers, original_registrar: 7 });
    assert.equal("previousNameservers" in delegation, false, JSON.stringify(original_name_servers));
    assert.equal("registrar" in delegation, false);
  }
  for (const original_registrar of ["", "   ", "\n\t"]) assert.equal("registrar" in await delegationFor({ original_registrar }), false);
  const noisy = await delegationFor({ original_registrar: `Line one\n\u202eLine\u0007 two ${"x".repeat(200)}` });
  assert.equal(noisy.registrar.startsWith("Line one Line two x"), true);
  assert.equal(noisy.registrar.length <= 80, true);
  assert.equal(/[\p{Cc}\p{Cf}]/u.test(noisy.registrar), false);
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
