import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { inspectTovuSmtpRelease, TOVU_SMTP_RELEASE_CANDIDATE } from "./fixtures/nodemailer-release.js";

const candidate = TOVU_SMTP_RELEASE_CANDIDATE;
const registry = "https://registry.npmjs.org/nodemailer";
const tarball = `https://registry.npmjs.org/nodemailer/-/nodemailer-${candidate}.tgz`;
const now = new Date("2026-11-30T12:00:00.000Z");
const bytes = Buffer.from("in-memory artifact bytes; never installed or executed");
const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

function fixture({ publishedAt = "2026-11-10T12:00:00.000Z", patch = {}, artifact = bytes,
  metadataStatus = 200, artifactStatus = 200 }: {
  publishedAt?: unknown; patch?: Record<string, unknown>; artifact?: Buffer;
  metadataStatus?: number; artifactStatus?: number;
}, _optional = {}) {
  const manifest = { name: "nodemailer", version: candidate, engines: { node: ">=20.0.0" },
    dist: { tarball, integrity }, ...patch };
  const metadata: { time: Record<string, unknown>; versions: Record<string, unknown> } = {
    time: { [candidate]: publishedAt }, versions: { [candidate]: manifest },
  };
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url === registry) return Response.json(metadata, { status: metadataStatus });
    if (url === tarball) return new Response(new Uint8Array(artifact), { status: artifactStatus });
    throw new Error("fixture received an unexpected request");
  };
  return { fetch, requests, metadata };
}

test("SMTP release evidence verifies publication age, engines and downloaded SHA-512 bytes", async () => {
  const h = fixture({});
  const evidence = await inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" });
  assert.deepEqual(evidence, { candidate, publishedAt: "2026-11-10T12:00:00.000Z",
    observedAt: now.toISOString(), minimumAgeDays: 14, engines: ">=20.0.0", nodeVersion: "24.1.0",
    tarball, integrity, artifactBytes: bytes.length });
  assert.deepEqual(h.requests.map(request => request.url), [registry, tarball]);
  for (const { init } of h.requests) {
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(new Headers(init?.headers).has("authorization"), false);
  }
});

for (const publishedAt of ["2026-11-16T12:00:00.000Z", "2026-11-16T12:00:00.001Z",
  "2026-12-01T00:00:00.000Z", "not-a-date", 0, null]) {
  test(`SMTP release evidence refuses a non-aged or invalid publication time: ${publishedAt}`, async () => {
    const h = fixture({ publishedAt });
    await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /publication/);
    assert.equal(h.requests.length, 1, "refusal must precede artifact download");
  });
}

test("SMTP release evidence accepts a publication older than fourteen days by one millisecond", async () => {
  const h = fixture({ publishedAt: "2026-11-16T11:59:59.999Z" });
  const evidence = await inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" });
  assert.equal(evidence.publishedAt, "2026-11-16T11:59:59.999Z");
});

test("SMTP release evidence refuses missing candidate metadata and publication time", async () => {
  const h = fixture({});
  delete h.metadata.versions[candidate];
  await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /manifest/);
  const missingTime = fixture({});
  delete missingTime.metadata.time[candidate];
  await assert.rejects(inspectTovuSmtpRelease({ fetch: missingTime.fetch, now, nodeVersion: "24.1.0" }), /publication/);
});

for (const patch of [{ name: "another-package" }, { version: "10.4.2" }, { engines: {} },
  { engines: { node: ">=26" } }, { engines: { node: "invalid range" } },
  { dependencies: { "unreviewed-package": "1.0.0" } },
  { optionalDependencies: { "unreviewed-package": "1.0.0" } },
  { peerDependencies: { "unreviewed-package": "1.0.0" } }, { bundleDependencies: ["unreviewed-package"] }]) {
  test(`SMTP release evidence refuses an unreviewed manifest: ${JSON.stringify(patch)}`, async () => {
    const h = fixture({ patch });
    await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /manifest|engines|dependencies/);
    assert.equal(h.requests.length, 1);
  });
}

for (const dist of [{ tarball: "https://other.example/nodemailer.tgz", integrity },
  { tarball: tarball + "?token=fixture-secret", integrity }, { tarball, integrity: "sha512-not-base64" },
  { tarball, integrity: "sha256-Zml4dHVyZQ==" }, { tarball }]) {
  test("SMTP release evidence refuses unexpected artifact metadata without fetching its URL", async () => {
    const h = fixture({ patch: { dist } });
    await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /artifact/);
    assert.deepEqual(h.requests.map(request => request.url), [registry]);
  });
}

test("SMTP release evidence refuses tampered downloaded bytes", async () => {
  const h = fixture({ artifact: Buffer.from("different artifact bytes") });
  await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /SHA-512/);
  assert.equal(h.requests.length, 2);
});

test("SMTP release evidence cancels an artifact stream exceeding four MiB", async () => {
  const h = fixture({});
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const fetch: typeof globalThis.fetch = async (input, init) =>
    String(input) === tarball ? new Response(stream) : h.fetch(input, init);
  await assert.rejects(inspectTovuSmtpRelease({ fetch, now, nodeVersion: "24.1.0" }), /artifact.*byte limit/);
  assert.equal(cancelled, true);
});

test("SMTP release evidence reports metadata and artifact HTTP failures without response bodies", async () => {
  for (const options of [{ metadataStatus: 503 }, { artifactStatus: 404 }]) {
    const h = fixture(options);
    await assert.rejects(inspectTovuSmtpRelease({ fetch: h.fetch, now, nodeVersion: "24.1.0" }), /Nodemailer .* HTTP (503|404)/);
  }
});

test("SMTP release evidence reports malformed registry JSON and preserves transport failure as cause", async () => {
  const malformed: typeof fetch = async () => new Response("fixture-secret-not-json");
  await assert.rejects(inspectTovuSmtpRelease({ fetch: malformed, now, nodeVersion: "24.1.0" }),
    { message: "Nodemailer registry metadata is not valid JSON" });
  const failure = new Error("private runner network detail");
  const unavailable: typeof fetch = async () => { throw failure; };
  await assert.rejects(inspectTovuSmtpRelease({ fetch: unavailable, now, nodeVersion: "24.1.0" }), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "Nodemailer registry metadata request failed");
    assert.equal(error.cause, failure);
    return true;
  });
});
