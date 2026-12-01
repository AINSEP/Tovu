import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, open, readFile, realpath, rm, symlink, truncate, writeFile, type FileHandle } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { PeerHttpClient } from "@jini-ai/cms/publish/content/peer-transport";
import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, PUBLISH_CONTENT_BUNDLE_MAX_BODY_BYTES } from "@jini-ai/cms/publish/transfer";
import { PUBLISH_CONTENT_BLOB_PROBE_MAX_SHAS } from "@jini-ai/cms/publish/transfer/blob-staging";
import { MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import { runContentExportCommand } from "../../commands/content-export.js";
import { runContentImportPlanCommand } from "../../commands/content-import-plan.js";
import { loadContentExportFolder } from "../../commands/content-import-folder.js";

const authorization = "Bearer opaque-content-import-credential";
const bytes = Buffer.from("portable image bytes");
const sha = createHash("sha256").update(bytes).digest("hex");
const bundle = {
  artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: 1, sourceLabel: "Original site",
  entities: [{ entityType: "page", id: "page-1", schemaVersion: 2, hashVersion: 1,
    contentHash: "page-hash", requiredBlobs: [sha], state: { slug: "about", title: "About" } }],
  blobManifest: [sha, sha],
};
const plan = { planId: "plan-1", planHash: "plan-hash", details: { rows: [{ entityType: "page", id: "page-1", status: "create" }] } };
type Request = Parameters<PeerHttpClient["send"]>[0];

async function fixture({ t }: { t: import("node:test").TestContext }, _optional = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-content-import-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const from = path.join(root, "export");
  const blob = path.join(from, "ws/content-export/blobs", sha.slice(0, 2), sha);
  await mkdir(path.dirname(blob), { recursive: true });
  await writeFile(blob, bytes);
  await writeFile(path.join(from, "bundle.json"), JSON.stringify(bundle));
  const calls: Request[] = [];
  const responses = new Map<string, { status: number; body: unknown }>([
    ["capabilities", { status: 200, body: { entityTypes: ["page"], features: [] } }],
    ["probe", { status: 200, body: { missing: [sha, sha] } }],
    [sha, { status: 200, body: { written: true } }],
    ["bundles", { status: 201, body: { bundleId: "bundle-1" } }],
    ["plan", { status: 200, body: plan }],
  ]);
  const httpClient: PeerHttpClient = { send: async request => {
    assert.equal(request.headers.authorization, authorization);
    assert.match(request.url, /^https:\/\/destination.example\/api\/admin\/v1\/workspaces\/destination%20workspace\/publish-content\//);
    calls.push(request);
    const response = responses.get(request.url.split("/").at(-1) ?? "");
    assert.ok(response, request.url);
    return { status: response.status, headers: {}, bodyText: JSON.stringify(response.body) };
  } };
  return { root, blob, calls, responses, required: { server: "https://destination.example", workspaceId: "destination workspace", from },
    optional: { httpClient, readRequest: async () => JSON.stringify({ authorization }) } };
}

test("content import-plan reads a real export, uploads shared verified bytes once, and returns the gated plan without confirming", async t => {
  const f = await fixture({ t });
  const exported = path.join(f.root, "round-trip");
  await runContentExportCommand({ server: "https://source.example", workspaceId: "source", out: exported }, {
    readRequest: f.optional.readRequest, httpClient: { send: async request => ({ status: 200, headers: {},
      bodyText: JSON.stringify(request.url.endsWith("/export") ? bundle : { sha256: sha, dataBase64: bytes.toString("base64") }),
    }) },
  });
  const result = await runContentImportPlanCommand({ ...f.required, from: exported }, f.optional);
  assert.deepEqual(f.calls.map(request => [request.method, request.url.split("/").at(-1)]),
    [["GET", "capabilities"], ["POST", "probe"], ["PUT", sha], ["POST", "bundles"], ["POST", "plan"]]);
  assert.deepEqual(JSON.parse(String(f.calls[2].body)), { dataBase64: bytes.toString("base64") });
  assert.deepEqual(JSON.parse(String(f.calls[3].body)), { ...bundle, blobManifest: [sha] });
  assert.deepEqual(JSON.parse(String(f.calls[4].body)), { bundleId: "bundle-1" });
  assert.equal(result.bundleId, "bundle-1");
  assert.deepEqual(result.plan, plan);
  assert.deepEqual(result.blobsUploaded, [sha]);
  assert.deepEqual(result.blobsUnavailable, []);
  assert.deepEqual(result.notSupportedByLive, []);
  assert.equal(JSON.stringify(result).includes(authorization.slice(7)), false);
  assert.deepEqual(JSON.parse(await readFile(path.join(exported, "bundle.json"), "utf8")), bundle);
});

test("content import-plan reports unsupported destination types and never uploads their blobs", async t => {
  const f = await fixture({ t });
  f.responses.set("capabilities", { status: 200, body: { entityTypes: [], features: [] } });
  const result = await runContentImportPlanCommand(f.required, f.optional);
  assert.deepEqual(result.notSupportedByLive, [{ entityType: "page", count: 1 }]);
  assert.deepEqual(f.calls.map(request => request.url.split("/").at(-1)), ["capabilities", "bundles", "plan"]);
  assert.deepEqual(JSON.parse(String(f.calls[1].body)).entities, []);
});

test("content import-plan reuses destination blobs on repeat planning", async t => {
  const f = await fixture({ t });
  await runContentImportPlanCommand(f.required, f.optional);
  f.calls.length = 0;
  f.responses.set("probe", { status: 200, body: { missing: [] } });
  const result = await runContentImportPlanCommand(f.required, f.optional);
  assert.deepEqual(result.blobsUploaded, []);
  assert.equal(f.calls.some(request => request.method === "PUT"), false);
  assert.deepEqual(result.plan, plan);
});

test("content import-plan stages an empty completed export without blob or capability requests", async t => {
  const f = await fixture({ t });
  const emptyPlan = { ...plan, details: { rows: [] } };
  f.responses.set("plan", { status: 200, body: emptyPlan });
  await writeFile(path.join(f.required.from, "bundle.json"), JSON.stringify({ ...bundle, entities: [], blobManifest: [] }));
  const result = await runContentImportPlanCommand(f.required, f.optional);
  assert.deepEqual(f.calls.map(request => request.url.split("/").at(-1)), ["bundles", "plan"]);
  assert.deepEqual(result.blobsUploaded, []);
  assert.deepEqual(result.plan, emptyPlan);
});

async function refuseBeforeCredentials({ f, expected }: {
  f: Awaited<ReturnType<typeof fixture>>; expected: RegExp;
}, _optional = {}) {
  await assert.rejects(runContentImportPlanCommand(f.required, { ...f.optional,
    readRequest: async () => assert.fail("invalid folder must be refused before credentials"),
  }), expected);
  assert.deepEqual(f.calls, []);
}

for (const [name, contents] of [
  ["invalid JSON", "{"], ["null", "null"], ["invalid version", JSON.stringify({ ...bundle, artifactFormatVersion: -1 })],
  ["null entity", JSON.stringify({ ...bundle, entities: [null] })],
  ["unsafe hash", JSON.stringify({ ...bundle, blobManifest: ["../../outside"] })],
  ["omitted required blob", JSON.stringify({ ...bundle, blobManifest: [] })],
  ["invalid required blobs", JSON.stringify({ ...bundle, entities: [{ ...bundle.entities[0], requiredBlobs: null }] })],
  ["non-string required blob", JSON.stringify({ ...bundle, entities: [{ ...bundle.entities[0], requiredBlobs: [7] }] })],
] as const) {
  test(`content import-plan refuses malformed folder before credentials: ${name}`, async t => {
    const f = await fixture({ t });
    await writeFile(path.join(f.required.from, "bundle.json"), contents);
    await refuseBeforeCredentials({ f, expected: /content import-plan:.*bundle|content import-plan:.*manifest/ });
  });
}

test("content import-plan refuses an incomplete folder and corrupt bytes before credentials or network", async t => {
  const f = await fixture({ t });
  await rm(path.join(f.required.from, "bundle.json"));
  await refuseBeforeCredentials({ f, expected: /cannot read.*bundle.json/ });
  await writeFile(path.join(f.required.from, "bundle.json"), JSON.stringify(bundle));
  await writeFile(f.blob, "corrupt");
  await refuseBeforeCredentials({ f, expected: /blob.*does not match/ });
  await rm(f.blob);
  await refuseBeforeCredentials({ f, expected: /cannot read.*blob/ });
});

test("content import-plan refuses a directory in place of an export blob", async t => {
  const f = await fixture({ t });
  await rm(f.blob);
  await mkdir(f.blob);
  await refuseBeforeCredentials({ f, expected: /blob.*regular file/ });
});

test("content import-plan refuses a missing export folder with a path-free message", async t => {
  const f = await fixture({ t });
  const missing = path.join(f.root, "private-missing-folder");
  await assert.rejects(runContentImportPlanCommand({ ...f.required, from: missing }, { ...f.optional,
    readRequest: async () => assert.fail("missing folder must be refused before stdin"),
  }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /cannot read the export folder/);
    assert.equal(error.message.includes(f.root), false);
    return true;
  });
  assert.deepEqual(f.calls, []);
});

for (const target of ["metadata", "blob", "directory"] as const) {
  test(`content import-plan refuses linked ${target} without following it`, async t => {
    const f = await fixture({ t });
    const linked = target === "metadata" ? path.join(f.required.from, "bundle.json")
      : target === "blob" ? f.blob : path.dirname(f.blob);
    const outside = path.join(f.root, "outside");
    if (target === "directory") {
      await mkdir(outside);
      await writeFile(path.join(outside, sha), bytes);
    } else await writeFile(outside, target === "metadata" ? JSON.stringify(bundle) : bytes);
    await rm(linked, { recursive: true });
    await symlink(outside, linked, target === "directory" ? "dir" : "file");
    await refuseBeforeCredentials({ f, expected: /linked|outside/ });
  });
}

for (const target of ["metadata", "blob"] as const) {
  test(`content import-plan bounds ${target} reads before credentials`, async t => {
    const f = await fixture({ t });
    await truncate(target === "metadata" ? path.join(f.required.from, "bundle.json") : f.blob,
      (target === "metadata" ? PUBLISH_CONTENT_BUNDLE_MAX_BODY_BYTES : MAX_DOCUMENT_BYTES) + 1);
    await refuseBeforeCredentials({ f, expected: /too large/ });
  });
}

test("content import-plan refuses manifests beyond the shared push probe limit before reading blobs", async t => {
  const f = await fixture({ t });
  const blobManifest = Array.from({ length: PUBLISH_CONTENT_BLOB_PROBE_MAX_SHAS + 1 }, (_, index) => index.toString(16).padStart(64, "0"));
  await writeFile(path.join(f.required.from, "bundle.json"), JSON.stringify({ ...bundle, blobManifest: [...blobManifest, sha] }));
  await refuseBeforeCredentials({ f, expected: /blob.*limit/ });
});

test("content import-plan detects a blob changed after preflight before uploading or staging", async t => {
  const f = await fixture({ t });
  await assert.rejects(runContentImportPlanCommand(f.required, { ...f.optional,
    readRequest: async () => { await writeFile(f.blob, "replaced after preflight"); return f.optional.readRequest(); },
  }), /blob.*does not match/);
  assert.deepEqual(f.calls.map(request => request.url.split("/").at(-1)), ["capabilities", "probe"]);
});

test("content import-plan refuses a peer request for bytes outside the folder manifest", async t => {
  const f = await fixture({ t });
  f.responses.set("probe", { status: 200, body: { missing: [sha, "a".repeat(64)] } });
  await assert.rejects(runContentImportPlanCommand(f.required, f.optional), /outside the selected manifest/);
  assert.equal(f.calls.some(request => request.method === "PUT" || request.url.endsWith("/bundles")), false);
});

test("content import-plan keeps opaque credentials out of destination refusal diagnostics", async t => {
  const f = await fixture({ t });
  f.responses.set("capabilities", { status: 403, body: { error: authorization } });
  await assert.rejects(runContentImportPlanCommand(f.required, f.optional), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /403/);
    assert.equal(error.message.includes(authorization.slice(7)), false);
    return true;
  });
});

for (const request of ["{", "null", "[]", JSON.stringify({ authorization: "Bearer " }), JSON.stringify({ authorization: "Bearer x\r\ny" })]) {
  test(`content import-plan refuses malformed stdin without network: ${request}`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentImportPlanCommand(f.required, { ...f.optional, readRequest: async () => request }),
      { name: "ValidationError", message: /content import-plan:/ });
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await readFile(f.blob), bytes);
  });
}

for (const server of ["invalid", "https://user:secret@destination.example", "https://destination.example/path", "http://192.168.1.1"]) {
  test(`content import-plan validates the server before credentials: ${server}`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentImportPlanCommand({ ...f.required, server }, { ...f.optional,
      readRequest: async () => assert.fail("invalid origin must be refused before stdin"),
    }), { name: "ValidationError", message: /content import-plan:/ });
    assert.deepEqual(f.calls, []);
  });
}

for (const field of ["workspaceId", "from"] as const) {
  test(`content import-plan requires ${field} before credentials`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentImportPlanCommand({ ...f.required, [field]: " " }, { ...f.optional,
      readRequest: async () => assert.fail("missing flags must be refused before stdin"),
    }), { name: "ValidationError", message: /content import-plan:/ });
    assert.deepEqual(f.calls, []);
  });
}

test("content import-plan uses the real guarded client on HTTP loopback", async t => {
  const f = await fixture({ t });
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    requests.push(request.url ?? "");
    assert.equal(request.headers.authorization, authorization);
    for await (const _chunk of request) { /* Drain the upload before replying on this real socket. */ }
    const result = f.responses.get(request.url?.split("/").at(-1) ?? "");
    assert.ok(result);
    response.writeHead(result.status, { "content-type": "application/json" });
    response.end(JSON.stringify(result.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const result = await runContentImportPlanCommand({ ...f.required, server: origin }, { readRequest: f.optional.readRequest });
  assert.deepEqual(result.plan, plan);
  assert.equal(requests.length, 5);
});

test("content import-plan refuses redirects without sending credentials to the redirect target", async t => {
  const f = await fixture({ t });
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(302, { location: "/redirect-target" });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await assert.rejects(runContentImportPlanCommand({ ...f.required, server: origin }, { readRequest: f.optional.readRequest }));
  assert.deepEqual(requests, ["/api/admin/v1/workspaces/destination%20workspace/publish-content/capabilities"]);
});

test("folder sources deduplicate hashes, default the label, and refuse reads outside the manifest", async t => {
  const f = await fixture({ t });
  const { sourceLabel: _label, ...unlabelled } = bundle;
  await writeFile(path.join(f.required.from, "bundle.json"), JSON.stringify(unlabelled));
  const loaded = await loadContentExportFolder({ from: f.required.from });
  assert.deepEqual(loaded.bundle, { ...unlabelled, sourceLabel: "Content export", blobManifest: [sha], skipped: [] });
  const present = { workspaceId: "untrusted-workspace", sha256: sha, storageKey: "untrusted-key" };
  assert.equal(await loaded.sources.blobSource.exists(present), true);
  const outside = "f".repeat(64);
  const absent = { ...present, sha256: outside };
  assert.equal(await loaded.sources.blobSource.exists(absent), false);
  assert.equal(loaded.sources.computeStorageKey(present), `ws/content-export/blobs/${sha.slice(0, 2)}/${sha}`);
  assert.deepEqual(await loaded.sources.blobSource.get(present), bytes);
  await assert.rejects(loaded.sources.blobSource.get(absent), {
    name: "ValidationError", message: "content import-plan: requested blob is outside the export manifest.",
  });
  assert.deepEqual(f.calls, []);
});

for (const change of ["grow", "shrink"] as const) {
  test(`folder refuses metadata that ${change}s between stat and read`, async t => {
    const f = await fixture({ t });
    const metadata = path.join(await realpath(f.required.from), "bundle.json");
    const probe = await open(metadata, "r");
    // Use real file reads; only schedule the competing writer at the precise read boundary.
    type ReadPort = { read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number; buffer: Buffer }> };
    const prototype = Object.getPrototypeOf(probe) as ReadPort;
    const originalRead = prototype.read;
    await probe.close();
    let changed = false;
    t.mock.method(prototype, "read", async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number) {
      if (!changed) {
        changed = true;
        if (change === "grow") await appendFile(metadata, " ");
        else await truncate(metadata, 0);
      }
      return originalRead.call(this, buffer, offset, length, position);
    });
    await assert.rejects(loadContentExportFolder({ from: f.required.from }), {
      name: "ValidationError",
      message: "content import-plan: export bundle.json changed while being read. Try again from a completed export.",
    });
    assert.equal(changed, true);
    assert.deepEqual(f.calls, []);
  });
}

test("folder refuses a directory used as bundle.json with the regular-file guidance", async t => {
  const f = await fixture({ t });
  const metadata = path.join(f.required.from, "bundle.json");
  await rm(metadata);
  await mkdir(metadata);
  await assert.rejects(loadContentExportFolder({ from: f.required.from }), {
    name: "ValidationError", message: "content import-plan: export bundle.json must be a regular file.",
  });
  assert.deepEqual(f.calls, []);
});
