import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError } from "@jini-ai/core";
import type { DomainDnsChecks } from "@jini-ai/observability/domain-dns";
import { EgressRefusedError, type HttpRequest } from "#src/platform/http/index";
import type { PublishHistoryEntry } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import type { PublishContentPeerRecord } from "@jini-ai/cms/publish/content/peer-registry";

let resolvedAddress = "8.8.8.8";
let dnsLookups = 0;
const dns = { resolve: async () => { dnsLookups++; return [resolvedAddress]; } };
const { createHttpClient } = await import("#src/platform/http/client");
const { readBundledPublicDnsResolverUrl, createPublicDnsResolver: resolverFromDeclaration, createTlsProbe, listSavedHostingHosts, bindDomainDnsChecks, DOMAIN_DNS_EGRESS_POLICY } = await import("../domain-dns-adapters.js");

const createPublicDnsResolver = (client: Parameters<typeof resolverFromDeclaration>[0]["client"], options: Parameters<typeof resolverFromDeclaration>[1] = {}) =>
  resolverFromDeclaration({ client, url: "https://resolver.example.test/dns-query" }, options);

function clientReturning(body: unknown, status = 200, truncated = false) {
  const requests: HttpRequest[] = [];
  return { requests, client: { send: async (request: HttpRequest) => { requests.push(request); return { status, headers: {}, bodyText: JSON.stringify(body), bodyTruncated: truncated }; } } };
}
test("public resolver sends only a bounded GET to its fixed DoH endpoint and keeps requested records", async () => {
  const h = clientReturning({ Status: 0, Answer: [{ name: "example.com.", type: 1, TTL: 120, data: "8.8.8.8" }, { name: "example.com.", type: 5, TTL: 30, data: "alias.example.com." }] });
  const signal = new AbortController().signal;
  assert.deepEqual(await createPublicDnsResolver(h.client, { createDeadline: () => signal }).query({ domain: "example.com", type: "A" }), { type: "A", status: "ok", records: [{ value: "8.8.8.8", ttl: 120 }] });
  assert.deepEqual(h.requests, [{ method: "GET", url: "https://resolver.example.test/dns-query?name=example.com&type=A", headers: { Accept: "application/dns-json" }, timeoutMs: 15000, signal, maxResponseBytes: 65536 }]);
});
test("ACME DNS owner names reach only the fixed public resolver, never an HTTPS target", async () => {
  const h = clientReturning({ Status: 0, Answer: [{ name: "_acme-challenge.example.com.", type: 5, TTL: 60, data: "validation.host.com." }] });
  assert.deepEqual(await createPublicDnsResolver(h.client).query({ domain: "_acme-challenge.example.com", type: "CNAME" }), {
    type: "CNAME", status: "ok", records: [{ value: "validation.host.com.", ttl: 60 }],
  });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]!.url, "https://resolver.example.test/dns-query?name=_acme-challenge.example.com&type=CNAME");
  await assert.rejects(createTlsProbe(h.client)({ domain: "_acme-challenge.example.com" }), {
    name: "ToolInputError", message: "domain_tls_status: pass a public DNS hostname such as 'example.com', without a URL, IP address, path, or port.",
  });
  assert.equal(h.requests.length, 1);
});
for (const [type, code, data] of [["AAAA", 28, "2606:4700::1111"], ["MX", 15, "10 mail.example.com."], ["TXT", 16, '"v=spf1 -all"'], ["NS", 2, "ns1.example.com."], ["CNAME", 5, "app.host.com."]] as const) {
  test(`DoH supports ${type}`, async () => {
    const h = clientReturning({ Status: 0, Answer: [{ name: "example.com.", type: code, TTL: 60, data }] });
    assert.deepEqual(await createPublicDnsResolver(h.client).query({ domain: "example.com", type }), { type, status: "ok", records: [{ value: data, ttl: 60 }] });
  });
}
for (const [body, expected] of [[{ Status: 3 }, "not-found"], [{ Status: 0 }, "no-data"]] as const) {
  test(`DNS ${expected} is not a transport failure`, async () => {
    assert.deepEqual(await createPublicDnsResolver(clientReturning(body).client).query({ domain: "example.com", type: "A" }), { type: "A", status: expected, records: [] });
  });
}
for (const [body, status, truncated] of [[{ Status: 0, TC: true }, 200, false], [{ Status: 2 }, 200, false], [{ Status: 0 }, 503, false], [{ Status: 0 }, 200, true], [{}, 200, false], [{ Status: 0, Answer: "bad" }, 200, false], [{ Status: 0, Answer: [{ name: "example.com.", type: 1, TTL: 60, data: "bad" }] }, 200, false]] as const) {
  test(`unusable DNS reply ${JSON.stringify(body)} refuses instead of claiming no records`, async () => {
    await assert.rejects(createPublicDnsResolver(clientReturning(body, status, truncated).client).query({ domain: "example.com", type: "A" }), { name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached." });
  });
}
for (const data of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "100.64.0.1", "224.0.0.1", "::1", "0:0:0:0:0:0:0:1", "fc00::1", "::ffff:127.0.0.1"]) {
  test(`DNS refuses non-public address ${data} without reflecting it`, async () => {
    const type = data.includes(":") ? "AAAA" : "A";
    const h = clientReturning({ Status: 0, Answer: [{ name: "example.com.", type: type === "A" ? 1 : 28, TTL: 60, data }] });
    await assert.rejects(createPublicDnsResolver(h.client).query({ domain: "example.com", type }), { name: "ToolInputError", message: "domain_lookup_dns: public DNS returned a non-public address. Internal addresses cannot be inspected with this tool." });
  });
}
test("DNS response caps refuse excess records and record values", async () => {
  for (const answers of [Array.from({ length: 51 }, () => ({ name: "example.com.", type: 16, TTL: 60, data: '"txt"' })), [{ name: "example.com.", type: 16, TTL: 60, data: "x".repeat(4097) }]]) {
    await assert.rejects(createPublicDnsResolver(clientReturning({ Status: 0, Answer: answers }).client).query({ domain: "example.com", type: "TXT" }), {
      name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached.",
    });
  }
});
test("HTTPS probe sends a credential-free HEAD and treats 404 as successful certificate validation", async () => {
  const h = clientReturning({}, 404);
  const signal = new AbortController().signal;
  assert.deepEqual(await createTlsProbe(h.client, { createDeadline: () => signal })({ domain: "example.com" }), { status: "verified", httpStatus: 404 });
  assert.deepEqual(h.requests, [{ method: "HEAD", url: "https://example.com/", headers: {}, timeoutMs: 15000, signal, maxResponseBytes: 65536 }]);
});
for (const [code, status] of [["CERT_HAS_EXPIRED", "invalid"], ["ERR_TLS_CERT_ALTNAME_INVALID", "invalid"], ["ECONNRESET", "unavailable"], [undefined, "unavailable"]] as const) {
  test(`TLS failure ${code} is sanitized and accurately classified`, async () => {
    const client = { send: async () => { throw Object.assign(new Error("secret internal details"), { code }); } };
    assert.deepEqual(await createTlsProbe(client)({ domain: "example.com" }), { status, httpStatus: null });
  });
}
test("egress refusal uses only the caller-safe message", async () => {
  const client = { send: async () => { throw new EgressRefusedError({ message: "private address 10.2.3.4" }, { callerSafeMessage: "non-public destination refused" }); } };
  await assert.rejects(createTlsProbe(client)({ domain: "example.com" }), { name: "ToolInputError", message: "domain_tls_status: non-public destination refused" });
});
test("production policy blocks all non-public addresses before transport and rechecks subsequent lookups", async () => {
  let connected = 0;
  const client = createHttpClient({ policy: DOMAIN_DNS_EGRESS_POLICY, transport: { requestPinned: async (request, peer) => { connected++; assert.equal(peer.ip, "8.8.8.8"); return { status: 302, headers: { location: "https://other.example/" }, bodyText: "" }; } } }, { dns });
  assert.deepEqual(DOMAIN_DNS_EGRESS_POLICY, { allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0, connectTimeoutMs: 15000, maxResponseBytes: 65536, maxDecompressedBytes: 65536 });
  resolvedAddress = "8.8.8.8";
  assert.deepEqual(await createTlsProbe(client)({ domain: "example.com" }), { status: "verified", httpStatus: 302 });
  assert.equal(connected, 1);
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "100.64.0.1", "224.0.0.1", "::1", "fc00::1", "ff02::1"]) {
    resolvedAddress = address;
    await assert.rejects(createTlsProbe(client)({ domain: "example.com" }), ToolInputError);
    assert.equal(connected, 1);
  }
  resolvedAddress = "8.8.8.8";
});
/** A complete saved peer; `listSavedHostingHosts` reads only its `baseUrl`. */
function savedPeer(baseUrl: string): PublishContentPeerRecord {
  return { workspaceId: "ws", id: `peer-${baseUrl}`, label: "Peer", baseUrl, remoteWorkspaceId: "remote-ws", sealed: null, masked: null, aadVersion: 1, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" };
}

/** A complete publish-history row; `listSavedHostingHosts` reads only `target`/`url`/`reachable`. */
function publishRow(target: string, url: string, reachable: boolean): PublishHistoryEntry {
  return { target, url, reachable, status: reachable ? "ready" : "unverified", projectName: "site", publishedAt: "2026-10-01T00:00:00.000Z", triggeredBy: "admin_ui" };
}

test("known hosting addresses are workspace scoped, credential-free HTTPS URLs from current peers and latest successful target publishes", async () => {
  const calls: unknown[] = [];
  const deps = {
    workspaceId: "ws", publishContentPeerRepo: { listByWorkspace: async (input: unknown) => { calls.push(input); return [savedPeer("https://app.example-host.dev"), savedPeer("http://private.local"), savedPeer("https://user:secret@leak.com")]; } },
    publishHistoryStore: { listDestinationHistory: async () => [], list: async (input: unknown) => { calls.push(input); return [publishRow("example-host", "https://new.example-host.dev", true), publishRow("example-host", "https://old.example-host.dev", true), publishRow("example-store", "https://unverified.com", false)]; } },
  };
  assert.deepEqual(await listSavedHostingHosts(deps), ["app.example-host.dev", "new.example-host.dev"]);
  assert.deepEqual(calls, [{ workspaceId: "ws" }, { workspaceId: "ws", limit: 100 }]);
});
test("an unconfirmed upload cannot erase the last confirmed hosting address", async () => {
  const deps = {
    workspaceId: "ws", publishContentPeerRepo: { listByWorkspace: async () => [] },
    publishHistoryStore: { listDestinationHistory: async () => [], list: async () => [
      publishRow("example-store", "https://unconfirmed.host.com", false),
      publishRow("example-store", "https://confirmed.host.com", true),
      publishRow("example-store", "https://older.host.com", true),
    ] },
  };
  assert.deepEqual(await listSavedHostingHosts(deps), ["confirmed.host.com"]);
});
test("resolver transport failures never become a false empty DNS answer", async () => {
  await assert.rejects(createPublicDnsResolver({ send: async () => { throw new Error("secret network detail"); } }).query({ domain: "example.com", type: "A" }), { name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached." });
});
test("one bad answer rejects the entire DNS response instead of returning the good subset", async () => {
  const h = clientReturning({ Status: 0, Answer: [{ name: "example.com.", type: 1, TTL: 60, data: "8.8.8.8" }, { name: "example.com.", type: 1, TTL: -1, data: "1.1.1.1" }] });
  await assert.rejects(createPublicDnsResolver(h.client).query({ domain: "example.com", type: "A" }), { name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached." });
});
test("wrapped certificate errors still classify invalid without raw error text", async () => {
  const client = { send: async () => { throw new Error("request failed", { cause: Object.assign(new Error("secret"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }) }); } };
  assert.deepEqual(await createTlsProbe(client)({ domain: "example.com" }), { status: "invalid", httpStatus: null });
});
test("outbound diagnostics report successful and failed outcomes without DNS/certificate payloads", async () => {
  const events: unknown[] = [];
  const options = { observe: (event: unknown) => { events.push(event); } };
  await createPublicDnsResolver(clientReturning({ Status: 0 }).client, options).query({ domain: "example.com", type: "A" });
  await createTlsProbe(clientReturning({}, 200).client, options)({ domain: "example.com" });
  await createTlsProbe({ send: async () => { throw Object.assign(new Error("secret"), { code: "CERT_HAS_EXPIRED" }); } }, options)({ domain: "example.com" });
  assert.deepEqual(events, [{ operation: "dns", outcome: "no-data" }, { operation: "tls", outcome: "verified" }, { operation: "tls", outcome: "invalid" }]);
});

test("an expired injected deadline stops both guarded diagnostics before DNS or transport", async () => {
  let connections = 0;
  const client = createHttpClient({ policy: DOMAIN_DNS_EGRESS_POLICY, transport: { requestPinned: async () => { connections++; throw new Error("must not connect"); } } }, { dns });
  const signal = AbortSignal.abort(new Error("deadline"));
  const lookupsBefore = dnsLookups;
  const receivers: unknown[] = [];
  const options = { createDeadline() { receivers.push(this); return signal; } };
  await assert.rejects(createPublicDnsResolver(client, options).query({ domain: "example.com", type: "A" }), {
    name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached.",
  });
  assert.deepEqual(await createTlsProbe(client, options)({ domain: "example.com" }), { status: "unavailable", httpStatus: null });
  assert.deepEqual(receivers, [options, options]);
  assert.equal(connections, 0);
  assert.equal(dnsLookups, lookupsBefore);
});

// L058a pins: shape checks apply even to records outside the requested type.
for (const answer of [null, 1, {}, { type: '1', name: 'example.com', data: '8.8.8.8', TTL: 1 },
  { type: 1, name: 1, data: '8.8.8.8', TTL: 1 }, { type: 1, name: 'example.com', data: 1, TTL: 1 },
  ...['1', 1.5, -1, null].map(TTL => ({ type: 16, name: 'example.com', data: 'text', TTL }))]) {
  test(`L058a DNS rejects malformed answer ${JSON.stringify(answer)}`, async () => {
    await assert.rejects(createPublicDnsResolver(clientReturning({ Status: 0, Answer: [answer] }).client)
      .query({ domain: 'example.com', type: 'A' }), { name: 'ToolInputError' });
  });
}
for (const body of [null, 3, { Status: 0, Answer: null }, { Status: 3, TC: true }]) {
  test(`L058a DNS envelope ${JSON.stringify(body)} keeps current status precedence`, async () => {
    const query = createPublicDnsResolver(clientReturning(body).client).query({ domain: 'example.com', type: 'A' });
    if (body !== null && typeof body === 'object' && body.Status === 0) {
      assert.deepEqual(await query, { type: 'A', status: 'no-data', records: [] });
    } else await assert.rejects(query, { name: 'ToolInputError' });
  });
}

function resolverSources(t: import("node:test").TestContext, declarations: unknown[]): string {
  const sourceRoot = mkdtempSync(path.join(tmpdir(), "dns-declarations-"));
  t.after(() => rmSync(sourceRoot, { recursive: true, force: true }));
  for (const [index, publicDnsResolver] of declarations.entries()) {
    const dir = path.join(sourceRoot, `example-${index}`); mkdirSync(dir);
    writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ extensions: { tovu: { publicDnsResolver } } }));
  }
  return sourceRoot;
}

test("public resolver data is read without activation and only one dns-json endpoint is accepted", t => {
  const endpoint = { format: "dns-json", url: "https://resolver.example.test/dns-query" };
  const sourceRoot = resolverSources(t, [undefined, endpoint]);
  assert.equal(readBundledPublicDnsResolverUrl({ sourceRoot }), endpoint.url);
  for (const declarations of [[], [undefined], [endpoint, endpoint], [null], [{ ...endpoint, format: "other" }], [{ ...endpoint, url: 7 }]]) {
    assert.throws(() => readBundledPublicDnsResolverUrl({ sourceRoot: resolverSources(t, declarations) }), { name: "ToolInputError" });
  }
  for (const url of ["not a url", "http://resolver.example.test", "https://user@resolver.example.test", "https://:pw@resolver.example.test", "https://resolver.example.test?q=1", "https://resolver.example.test/#x"]) {
    assert.throws(() => readBundledPublicDnsResolverUrl({ sourceRoot: resolverSources(t, [{ ...endpoint, url }]) }), { name: "ToolInputError" });
  }
});
test("unreadable or malformed resolver manifests refuse without leaking their contents", t => {
  for (const unreadable of [false, true]) {
    const sourceRoot = resolverSources(t, [undefined]);
    const file = path.join(sourceRoot, "example-0", "plugin.json");
    if (unreadable) { rmSync(file); mkdirSync(file); }
    else writeFileSync(file, "{secret malformed data");
    assert.throws(() => readBundledPublicDnsResolverUrl({ sourceRoot }), { message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached." });
  }
});

test("plugins with no public resolver extension are inert data", t => {
  const sourceRoot = resolverSources(t, [{ format: "dns-json", url: "https://resolver.example.test/query" }, undefined]);
  const file = path.join(sourceRoot, "example-1", "plugin.json");
  for (const manifest of [null, {}, { extensions: null }, { extensions: {} }, { extensions: { tovu: null } }]) {
    writeFileSync(file, JSON.stringify(manifest));
    assert.equal(readBundledPublicDnsResolverUrl({ sourceRoot }), "https://resolver.example.test/query");
  }
});

test('broken unrelated manifests are skipped and the composed DNS resolver reads shipped data once', async t => {
  const endpoint = { format: 'dns-json', url: 'https://resolver.example.test/dns-query' };
  const sourceRoot = resolverSources(t, [undefined, endpoint]);
  writeFileSync(path.join(sourceRoot, 'example-0/plugin.json'), '{');
  assert.equal(readBundledPublicDnsResolverUrl({ sourceRoot }), endpoint.url);
  const { createBundledPublicDnsResolver } = await import('../domain-dns-adapters.js');
  const resolver = createBundledPublicDnsResolver({ client: clientReturning({ Status: 0 }).client, sourceRoot });
  rmSync(sourceRoot, { recursive: true });
  assert.deepEqual(await resolver.query({ domain: 'example.com', type: 'A' }), { type: 'A', status: 'no-data', records: [] });
  assert.throws(() => readBundledPublicDnsResolverUrl({ sourceRoot }), { name: 'ToolInputError' });
  const unavailable = createBundledPublicDnsResolver({ client: clientReturning({ Status: 0 }).client, sourceRoot });
  await assert.rejects(unavailable.query({ domain: 'example.com', type: 'A' }), { name: 'ToolInputError' });
});

for (const namespace of ["jini", "tovu"]) {
  test(`public resolver accepts ${namespace} metadata without executing a plugin`, t => {
    const endpoint = { format: "dns-json", url: "https://resolver.example.test/query" };
    const root = resolverSources(t, [undefined]);
    writeFileSync(path.join(root, "example-0/plugin.json"), JSON.stringify({ extensions: { [namespace]: { publicDnsResolver: endpoint } } }));
    assert.equal(readBundledPublicDnsResolverUrl({ sourceRoot: root }), endpoint.url);
  });
}

test("portable resolver metadata takes precedence and malformed portable data cannot fall back", t => {
  const root = resolverSources(t, [undefined]);
  const legacy = { publicDnsResolver: { format: "dns-json", url: "https://legacy.example.test/query" } };
  const current = { publicDnsResolver: { format: "dns-json", url: "https://current.example.test/query" } };
  const manifestPath = path.join(root, "example-0/plugin.json");
  writeFileSync(manifestPath, JSON.stringify({ extensions: { jini: current, tovu: legacy } }));
  assert.equal(readBundledPublicDnsResolverUrl({ sourceRoot: root }), current.publicDnsResolver.url);
  for (const jini of [null, {}, { publicDnsResolver: null }]) {
    writeFileSync(manifestPath, JSON.stringify({ extensions: { jini, tovu: legacy } }));
    assert.throws(() => readBundledPublicDnsResolverUrl({ sourceRoot: root }), { name: "ToolInputError" });
  }
});

test("a resolver reply that is not JSON refuses instead of claiming no records", async () => {
  const client = { send: async () => ({ status: 200, headers: {}, bodyText: "<html>busy</html>", bodyTruncated: false }) };
  await assert.rejects(createPublicDnsResolver(client).query({ domain: "example.com", type: "A" }), { name: "ToolInputError", message: "domain_lookup_dns: the public DNS resolver could not answer. Try again later; no DNS conclusion was reached." });
});

test("known hosting addresses drop saved HTTPS URLs that carry a port or only a password", async () => {
  const deps = {
    workspaceId: "ws", publishContentPeerRepo: { listByWorkspace: async () => [savedPeer("https://ported.example-host.dev:8443"), savedPeer("https://:pw@pass.example-host.dev"), savedPeer("https://kept.example-host.dev")] },
    publishHistoryStore: { listDestinationHistory: async () => [], list: async () => [] },
  };
  assert.deepEqual(await listSavedHostingHosts(deps), ["kept.example-host.dev"]);
});

test("known hosting addresses skip saved values that are not URLs or name no public domain, keeping the rest", async () => {
  const deps = {
    workspaceId: "ws", publishContentPeerRepo: { listByWorkspace: async () => [savedPeer("not a url"), savedPeer("https://intranet"), savedPeer("https://127.0.0.1"), savedPeer("https://kept.example-host.dev")] },
    publishHistoryStore: { listDestinationHistory: async () => [], list: async () => [] },
  };
  assert.deepEqual(await listSavedHostingHosts(deps), ["kept.example-host.dev"]);
});

test("the bound domain checks authorize each operation, then run this host's TLS probe and saved-host list", async () => {
  const authorized: unknown[] = [], probed: unknown[] = [], listed: unknown[] = [];
  const resolver = { query: async () => { throw new Error("no DNS query expected without saved hosts"); } };
  const createChecks = bindDomainDnsChecks({
    resolver: resolver as unknown as Parameters<typeof bindDomainDnsChecks>[0]["resolver"],
    probeTls: async (input) => { probed.push(input); return { status: "verified" as const, httpStatus: 200 }; },
    listExpectedHosts: async (required) => { listed.push(required); return []; },
  });
  // The tool deps type the checks loosely; the binding returns the diagnostics package's own checks.
  const checks = createChecks({ authorize: (async (input: unknown) => { authorized.push(input); }) as never }) as DomainDnsChecks;
  const tls = await checks.tlsStatus({ domain: "Example.com" });
  assert.deepEqual([tls.domain, tls.status, tls.httpStatus], ["example.com", "verified", 200]);
  assert.deepEqual(probed, [{ domain: "example.com" }]);
  const dns = await checks.checkDns({ domain: "example.com" });
  assert.deepEqual([dns.status, dns.expectedHost], ["unknown", null]);
  assert.deepEqual(listed, [{}]);
  assert.deepEqual(authorized, [{ operation: "tls-status" }, { operation: "check-dns" }]);
});
