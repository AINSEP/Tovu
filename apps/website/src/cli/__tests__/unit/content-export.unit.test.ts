import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PUBLISH_CONTENT_PULL_MAX_BLOBS, type PeerHttpClient } from "@jini-ai/cms/publish/content/peer-transport";
import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION } from "@jini-ai/cms/publish/transfer";
import { runContentExportCommand } from "../../commands/content-export.js";

const AUTHORIZATION = "Bearer opaque-export-test-credential";
const bytes = Buffer.from("portable image bytes");
const sha = createHash("sha256").update(bytes).digest("hex");
const bundle = {
  artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: 1, sourceLabel: "Source site",
  entities: [{ entityType: "page", id: "page-1", schemaVersion: 2, hashVersion: 1,
    contentHash: "page-hash", requiredBlobs: [sha], state: { slug: "about", title: "About" } }],
  blobManifest: [sha, sha],
};

async function fixture({ t }: { t: import("node:test").TestContext }, _optional = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-content-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const responses = new Map<string, { status: number; body: unknown }>([
    ["export", { status: 200, body: bundle }],
    [sha, { status: 200, body: { sha256: sha, dataBase64: bytes.toString("base64") } }],
  ]);
  const httpClient: PeerHttpClient = { send: async request => {
    requests.push(request.url);
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, AUTHORIZATION);
    assert.match(request.url, /^https:\/\/source.example\/api\/admin\/v1\/workspaces\/source%20workspace\/publish-content\//);
    const response = responses.get(request.url.split("/").at(-1) ?? "");
    assert.ok(response, request.url);
    return { status: response.status, headers: {}, bodyText: JSON.stringify(response.body) };
  } };
  return { root, requests, responses, required: { server: "https://source.example", workspaceId: "source workspace", out: path.join(root, "export") },
    optional: { httpClient, readRequest: async () => JSON.stringify({ authorization: AUTHORIZATION }) } };
}

test("content export preserves the Publish Content envelope and downloads shared verified bytes once", async t => {
  const f = await fixture({ t });
  const result = await runContentExportCommand(f.required, f.optional);
  const saved = await readFile(path.join(f.required.out, "bundle.json"), "utf8");
  assert.deepEqual(JSON.parse(saved), bundle);
  assert.deepEqual(await readFile(path.join(f.required.out, "ws/content-export/blobs", sha.slice(0, 2), sha)), bytes);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(result, { outputDir: f.required.out, entityCount: 1, blobCount: 1 });
  assert.equal(saved.includes(AUTHORIZATION.slice(7)), false);
});

test("content export refuses existing output without reading credentials or changing files", async t => {
  const f = await fixture({ t });
  await mkdir(f.required.out);
  await writeFile(path.join(f.required.out, "keep.txt"), "keep");
  await assert.rejects(runContentExportCommand(f.required, { ...f.optional,
    readRequest: async () => assert.fail("existing output must be refused before credentials are read"),
  }), /output directory already exists/);
  assert.deepEqual(await readdir(f.required.out), ["keep.txt"]);
  assert.equal(await readFile(path.join(f.required.out, "keep.txt"), "utf8"), "keep");
  assert.deepEqual(f.requests, []);
});

test("content export removes its incomplete directory when required bytes are missing", async t => {
  const f = await fixture({ t });
  f.responses.set(sha, { status: 404, body: { code: "BLOB_NOT_FOUND" } });
  await assert.rejects(runContentExportCommand(f.required, f.optional), /1 required blob.*unavailable/);
  await assert.rejects(access(f.required.out), { code: "ENOENT" });
});

test("content export rejects corrupt bytes and removes incomplete output", async t => {
  const f = await fixture({ t });
  f.responses.set(sha, { status: 200, body: { sha256: sha, dataBase64: Buffer.from("wrong").toString("base64") } });
  await assert.rejects(runContentExportCommand(f.required, f.optional), /do not hash/);
  await assert.rejects(access(f.required.out), { code: "ENOENT" });
});

test("content export keeps opaque credentials out of upstream failure diagnostics", async t => {
  const f = await fixture({ t });
  f.responses.set("export", { status: 403, body: { error: AUTHORIZATION } });
  await assert.rejects(runContentExportCommand(f.required, f.optional), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /403/);
    assert.equal(error.message.includes(AUTHORIZATION.slice(7)), false);
    return true;
  });
  await assert.rejects(access(f.required.out), { code: "ENOENT" });
});

for (const server of ["not a url", "https://user:secret@source.example", "https://source.example/path", "http://192.168.1.1", "https://source.example/?secret=value"]) {
  test(`content export rejects invalid server before stdin: ${server}`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentExportCommand({ ...f.required, server }, { ...f.optional,
      readRequest: async () => assert.fail("invalid origin must be refused before stdin"),
    }), { name: "ValidationError" });
    assert.deepEqual(f.requests, []);
    await assert.rejects(access(f.required.out), { code: "ENOENT" });
  });
}

for (const request of ["{", "null", "[]", JSON.stringify({ authorization: "Bearer " }), JSON.stringify({ authorization: "Bearer x\r\ny" })]) {
  test(`content export rejects malformed stdin and cleans up: ${request}`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentExportCommand(f.required, { ...f.optional, readRequest: async () => request }), { name: "ValidationError" });
    assert.deepEqual(f.requests, []);
    await assert.rejects(access(f.required.out), { code: "ENOENT" });
  });
}

for (const missing of ["workspaceId", "out"] as const) {
  test(`content export requires ${missing} before reading credentials or creating output`, async t => {
    const f = await fixture({ t });
    await assert.rejects(runContentExportCommand({ ...f.required, [missing]: " " }, { ...f.optional,
      readRequest: async () => assert.fail("missing flags must be refused before stdin"),
    }), { name: "ValidationError" });
    assert.deepEqual(f.requests, []);
    assert.deepEqual(await readdir(f.root), []);
  });
}

test("content export never uses the source workspace as a filesystem path", async t => {
  const f = await fixture({ t });
  const requests: string[] = [];
  const httpClient: PeerHttpClient = { send: async request => {
    requests.push(request.url);
    const response = request.url.endsWith("/export") ? bundle : { sha256: sha, dataBase64: bytes.toString("base64") };
    return { status: 200, headers: {}, bodyText: JSON.stringify(response) };
  } };
  await runContentExportCommand({ ...f.required, workspaceId: "../../outside" }, { ...f.optional, httpClient });
  assert.ok(requests.every(url => url.includes("/workspaces/..%2F..%2Foutside/")));
  assert.deepEqual(await readFile(path.join(f.required.out, "ws/content-export/blobs", sha.slice(0, 2), sha)), bytes);
});

test("content export uses the real guarded client with explicit HTTP loopback", async t => {
  const f = await fixture({ t });
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url ?? "");
    assert.equal(request.headers.authorization, AUTHORIZATION);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url?.endsWith("/export") ? bundle : { sha256: sha, dataBase64: bytes.toString("base64") }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await runContentExportCommand({ ...f.required, server: origin }, { readRequest: f.optional.readRequest });
  assert.equal(requested.length, 2);
  assert.deepEqual(JSON.parse(await readFile(path.join(f.required.out, "bundle.json"), "utf8")), bundle);
});

test("content export refuses redirects without forwarding its credential to the redirect target", async t => {
  const f = await fixture({ t });
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(request.url ?? "");
    response.writeHead(302, { location: "/must-not-follow" });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await assert.rejects(runContentExportCommand({ ...f.required, server: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    { readRequest: f.optional.readRequest }));
  assert.deepEqual(requested, ["/api/admin/v1/workspaces/source%20workspace/publish-content/export"]);
  await assert.rejects(access(f.required.out), { code: "ENOENT" });
});

test("content export finishes beyond the peer downloader's per-call cap", async t => {
  const f = await fixture({ t });
  const blobs = new Map<string, Buffer>();
  for (let index = 0; index <= PUBLISH_CONTENT_PULL_MAX_BLOBS; index++) {
    const content = Buffer.from(`blob ${index}`);
    blobs.set(createHash("sha256").update(content).digest("hex"), content);
  }
  const manifest = [...blobs.keys()];
  let downloads = 0;
  const httpClient: PeerHttpClient = { send: async request => {
    if (request.url.endsWith("/export")) {
      return { status: 200, headers: {}, bodyText: JSON.stringify({ ...bundle, entities: [], blobManifest: manifest }) };
    }
    const hash = request.url.split("/").at(-1) ?? "";
    const content = blobs.get(hash);
    assert.ok(content);
    downloads++;
    return { status: 200, headers: {}, bodyText: JSON.stringify({ sha256: hash, dataBase64: content.toString("base64") }) };
  } };
  const result = await runContentExportCommand(f.required, { ...f.optional, httpClient });
  assert.equal(result.blobCount, manifest.length);
  assert.equal(downloads, manifest.length);
  for (const hash of manifest) {
    assert.deepEqual(await readFile(path.join(f.required.out, "ws/content-export/blobs", hash.slice(0, 2), hash)), blobs.get(hash));
  }
});

for (const invalid of [
  { ...bundle, blobManifest: ["../../outside"] },
  { ...bundle, blobManifest: [] },
  { ...bundle, entities: [null] },
  { ...bundle, entities: [{ ...bundle.entities[0], requiredBlobs: null }] },
]) {
  test(`content export refuses unsafe or incomplete manifests before blob I/O: ${JSON.stringify(invalid.blobManifest)}`, async t => {
    const f = await fixture({ t });
    f.responses.set("export", { status: 200, body: invalid });
    await assert.rejects(runContentExportCommand(f.required, f.optional), { name: "ValidationError" });
    assert.equal(f.requests.length, 1);
    await assert.rejects(access(f.required.out), { code: "ENOENT" });
  });
}

test("content export writes an empty authorized bundle without requesting unrelated blobs", async t => {
  const f = await fixture({ t });
  const empty = { ...bundle, entities: [], blobManifest: [] };
  f.responses.set("export", { status: 200, body: empty });
  const result = await runContentExportCommand(f.required, f.optional);
  assert.deepEqual(result, { outputDir: f.required.out, entityCount: 0, blobCount: 0 });
  assert.deepEqual(JSON.parse(await readFile(path.join(f.required.out, "bundle.json"), "utf8")), empty);
  assert.equal(f.requests.length, 1);
});

test("content export preserves a missing-parent filesystem error before reading credentials", async t => {
  const f = await fixture({ t });
  const out = path.join(f.root, "missing-parent", "export");
  let reads = 0;
  await assert.rejects(runContentExportCommand({ ...f.required, out }, { ...f.optional,
    readRequest: async () => { reads++; return f.optional.readRequest(); },
  }), { code: "ENOENT" });
  assert.equal(reads, 0);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await readdir(f.root), []);
});
