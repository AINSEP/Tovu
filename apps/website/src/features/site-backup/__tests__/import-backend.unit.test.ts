/**
 * Pins the import backend's input contract and every refusal/recovery text the backend records,
 * so its steps can move without changing what a caller or a stored import row says.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createSiteImportBackend } from "../import-backend.js";
import { parseSiteImportInput } from "@jini-ai/devops/backup/site/import-backend";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import type { HttpResponse } from "../../../platform/http/index.js";
import { importFixture, OWNER_PASSWORD } from "./import.fixture.js";
import { assertReporterDiagnostics, recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { ProductEvent } from "@jini-ai/core/contracts/observability";

const UPLOAD_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const INPUT = (message: string) => ({ code: "INVALID_INPUT", message });
const SOURCE = INPUT("Provide exactly one source: url or uploadId; optional displayName and requestId only.");

// parseSiteImportInput ------------------------------------------------------------------------

for (const [label, input] of [
  ["null", null], ["a string", "https://a.example/x.zip"], ["an array", [UPLOAD_ID]], ["an unknown key", { uploadId: UPLOAD_ID, path: "/etc" }],
  ["both sources", { uploadId: UPLOAD_ID, url: "https://a.example/x.zip" }], ["no source", { displayName: "Copy" }],
] as const) {
  test(`input with ${label} is refused as a source error`, () => { assert.throws(() => parseSiteImportInput({ input }), SOURCE); });
}
test("an array carrying a url property is refused as a source error", () => {
  assert.throws(() => parseSiteImportInput({ input: Object.assign([], { url: "https://a.example/x.zip" }) }), SOURCE);
});
for (const displayName of [42, "  ", "x".repeat(201)]) {
  test(`displayName ${JSON.stringify(displayName).slice(0, 12)} is refused`, () => {
    assert.throws(() => parseSiteImportInput({ input: { uploadId: UPLOAD_ID, displayName } }), INPUT("displayName must be 1..200 characters."));
  });
}
for (const requestId of [7, "", "has space", "x".repeat(129)]) {
  test(`requestId ${JSON.stringify(requestId).slice(0, 12)} is refused`, () => {
    assert.throws(() => parseSiteImportInput({ input: { uploadId: UPLOAD_ID, requestId } }), INPUT("requestId must be 1..128 letters, digits, dashes or underscores."));
  });
}
for (const url of [42, "https://a.example/" + "x".repeat(4096), "not a url"]) {
  test(`url ${JSON.stringify(url).slice(0, 16)} is refused as not an HTTPS share URL`, () => {
    assert.throws(() => parseSiteImportInput({ input: { url } }), INPUT("url must be an HTTPS share URL."));
  });
}
for (const url of ["http://a.example/x.zip", "https://user@a.example/x.zip", "https://:pw@a.example/x.zip", "https://a.example/x.zip#frag"]) {
  test(`url ${url} is refused for scheme, credentials or fragment`, () => {
    assert.throws(() => parseSiteImportInput({ input: { url } }), INPUT("Import URLs require HTTPS without credentials or fragments."));
  });
}
for (const uploadId of [7, "../../etc/passwd", UPLOAD_ID.toUpperCase()]) {
  test(`uploadId ${JSON.stringify(uploadId).slice(0, 16)} is refused`, () => {
    assert.throws(() => parseSiteImportInput({ input: { uploadId } }), INPUT("uploadId must come from the authenticated ZIP upload endpoint."));
  });
}
test("a URL source is normalised to its href and optional fields are kept only when given", () => {
  assert.deepEqual(parseSiteImportInput({ input: { url: "https://A.example/x.zip" } }), { source: { url: "https://a.example/x.zip" } });
  assert.deepEqual(parseSiteImportInput({ input: { uploadId: UPLOAD_ID, displayName: "x".repeat(200), requestId: "r-1_A" } }), { source: { uploadId: UPLOAD_ID }, displayName: "x".repeat(200), requestId: "r-1_A" });
});

// Backend refusals and recorded errors -------------------------------------------------------

const response = (overrides: Partial<HttpResponse>): HttpResponse => ({ status: 200, headers: { "content-type": "application/zip" }, bodyText: "", bodyBytes: Buffer.alloc(0), bodyBytesTruncated: false, ...overrides });
const URL_SOURCE = { url: "https://public.example/site.tovu.zip" };

test("an upload over the archive cap is refused with the upload cap message", async t => {
  const h = await importFixture(t);
  await assert.rejects(h.backend.upload({ principalId: "owner", archive: Buffer.alloc(SHARE_LIMITS.maxArchiveBytes + 1) }), { code: "LIMIT_EXCEEDED", message: "Upload exceeds the 300 MiB ZIP cap." });
});
test("a fifth staged payload is refused with the staging budget message", async t => {
  const h = await importFixture(t);
  for (let n = 0; n < 4; n++) { const uploadId = randomUUID(); fs.writeFileSync(h.registry.uploadPath({ uploadId }), "staged"); h.registry.saveUpload({ row: { uploadId, principalId: "owner", createdAt: Date.now() } }); }
  await assert.rejects(h.backend.upload({ principalId: "owner", archive: h.archive }), { code: "BUSY", message: "Four imports are staged. Complete owner setup or wait for expiry before uploading another." });
});
test("low private staging space is refused with the staging space message", async t => {
  const h = await importFixture(t), space = fs.statfsSync(h.registry.directory);
  t.mock.method(fs, "statfsSync", () => ({ ...space, bavail: 0 }));
  await assert.rejects(h.backend.upload({ principalId: "owner", archive: h.archive }), { code: "INSUFFICIENT_STORAGE", message: "Import requires 900 MiB of free private staging space." });
});
test("a URL import checks the staging budget; an upload import does not", async t => {
  const h = await importFixture(t), upload = await h.backend.upload({ principalId: "owner", archive: h.archive });
  for (let n = 0; n < 4; n++) { const uploadId = randomUUID(); fs.writeFileSync(h.registry.uploadPath({ uploadId }), "staged"); h.registry.saveUpload({ row: { uploadId, principalId: "owner", createdAt: Date.now() } }); }
  await assert.rejects(h.backend.importBackup({ principalId: "owner", source: URL_SOURCE }), { code: "BUSY", message: "Four imports are staged. Complete owner setup or wait for expiry before uploading another." });
  assert.equal((await h.backend.importBackup({ principalId: "owner", source: upload })).state, "needs-owner");
});
test("a request id reused for another source is refused", async t => {
  const h = await importFixture(t), upload = await h.backend.upload({ principalId: "owner", archive: h.archive });
  await h.backend.importBackup({ principalId: "owner", source: upload, requestId: "retry" });
  await assert.rejects(h.backend.importBackup({ principalId: "owner", source: URL_SOURCE, requestId: "retry" }), { code: "REQUEST_CONFLICT", message: "requestId already belongs to another source." });
});
test("a consumed upload is refused, and its failed row keeps Jini's fixed sentence with the cause in the incident record", async t => {
  const h = await importFixture(t), { reporter, records } = recordingComposedReporter();
  const backend = createSiteImportBackend({ ...h.backendPorts, reporter });
  const upload = await backend.upload({ principalId: "owner", archive: h.archive });
  await backend.importBackup({ principalId: "owner", source: upload });
  const message = "This upload was already imported. Use the original requestId or upload again for a separate site.";
  await assert.rejects(backend.importBackup({ principalId: "owner", source: upload }), { code: "UPLOAD_USED", message });
  // Why: Jini 0.7.43 records a failed verify step as one fixed sentence plus its error id on the row; the refusal wording the caller was thrown stays out of the row and goes to the incident record.
  const rows = (await backend.list({ principalId: "owner" })).filter(row => row.state === "failed");
  assert.equal(rows.length, 1);
  assert.match(String(rows[0]?.error), /^Archive verification failed\. No site was created\. \(error ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}\)$/);
  assertReporterDiagnostics({ records, operation: "Verify import archive", diagnostics: [/This upload was already imported/] });
});
test("an import stopped before its uploaded file was read still removes that file", async t => {
  const h = await importFixture(t), upload = await h.backend.upload({ principalId: "owner", archive: h.archive });
  assert.ok(fs.existsSync(h.registry.uploadPath(upload)), "the upload is on disk first");
  await assert.rejects(h.backend.importBackup({ principalId: "owner", source: upload }, { signal: AbortSignal.abort(new Error("app quitting")) }), { message: "app quitting" });
  assert.equal(fs.existsSync(h.registry.uploadPath(upload)), false);
});
test("an already-aborted caller signal fails the import before anything is fetched", async t => {
  const h = await importFixture(t); let fetched = false;
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => { fetched = true; return response({}); } } });
  await assert.rejects(backend.importBackup({ principalId: "owner", source: URL_SOURCE }, { signal: AbortSignal.abort(new Error("caller cancelled")) }), { message: "caller cancelled" });
  assert.equal(fetched, false);
  assert.equal((await backend.list({ principalId: "owner" }))[0]?.error, "Archive verification failed. No site was created.");
});
test("a replayed requestId for a finished share import returns its recorded result without another download", async t => {
  const h = await importFixture(t), link = (query: string) => ({ url: "https://files.example.com/_share/sample-path-token/shop.tovu.zip" + query });
  const fetched: string[] = [];
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async request => { fetched.push(request.url); return response({ bodyBytes: h.archive }); } } });
  const first = await backend.importBackup({ principalId: "owner", source: link("?k=one"), requestId: "again" });
  await backend.completeOwner({ principalId: "owner", importId: first.importId, adminPassword: OWNER_PASSWORD });
  assert.equal((await backend.importBackup({ principalId: "owner", source: link("?k=one"), requestId: "again" })).importId, first.importId);
  assert.deepEqual(fetched, [link("?k=one").url]);
  assert.deepEqual(backend.get({ principalId: "owner", importId: first.importId }).source, { url: "https://files.example.com" });
  await assert.rejects(backend.importBackup({ principalId: "owner", source: { url: "https://other.example.com/shop.tovu.zip?k=one" }, requestId: "again" }), { code: "REQUEST_CONFLICT" });
});
test("a replayed failed share import keeps the origin and returns its failure without another download", async t => {
  const h = await importFixture(t);
  let fetched = 0;
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => { fetched++; return response({ status: 503 }); } } });
  const input = { principalId: "owner", source: { url: "https://files.example.com/_share/sample-path-token/shop.tovu.zip?k=one" }, requestId: "failed-retry" };
  await assert.rejects(backend.importBackup(input), { code: "DOWNLOAD_FAILED" });
  const history = await backend.list({ principalId: "owner" });
  assert.equal(history.length, 1);
  assert.deepEqual(history[0]!.source, { url: "https://files.example.com" });
  const replay = await backend.importBackup(input);
  assert.equal(replay.importId, history[0]!.importId);
  assert.equal(replay.status, "failed");
  assert.equal(fetched, 1);
});

test("the download request is a bounded identity GET of the share URL", async t => {
  const h = await importFixture(t); const sent: unknown[] = [];
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async request => { sent.push({ ...request, signal: request.signal instanceof AbortSignal }); return response({ bodyBytes: h.archive }); } } });
  await backend.importBackup({ principalId: "owner", source: URL_SOURCE });
  assert.deepEqual(sent, [{ method: "GET", url: URL_SOURCE.url, headers: { Accept: "application/zip", "Accept-Encoding": "identity" }, idleTimeoutMs: 30_000, totalDeadlineMs: 240_000, maxResponseBytes: SHARE_LIMITS.maxArchiveBytes, bodyAs: "bytes", signal: true }]);
});
for (const [label, overrides] of [["a non-200 status", { status: 206 }], ["no body", { bodyBytes: undefined }], ["a truncated body", { bodyBytesTruncated: true }]] as const) {
  test(`a download with ${label} is refused as a failed download`, async t => {
    const h = await importFixture(t);
    const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => response({ bodyBytes: h.archive, ...overrides }) } });
    await assert.rejects(backend.importBackup({ principalId: "owner", source: URL_SOURCE }), { code: "DOWNLOAD_FAILED", message: "Share download failed or exceeded the 300 MiB archive cap." });
  });
}
const REFUSED_CONTENT_TYPES: Record<string, string>[] = [{}, { "content-type": "" }, { "content-type": "text/html" }];
for (const headers of REFUSED_CONTENT_TYPES) {
  test(`a download with content type ${JSON.stringify(headers)} is refused`, async t => {
    const h = await importFixture(t);
    const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => response({ headers, bodyBytes: h.archive }) } });
    await assert.rejects(backend.importBackup({ principalId: "owner", source: URL_SOURCE }), { code: "INVALID_CONTENT_TYPE", message: "Share download must have a ZIP or binary Content-Type." });
  });
}
test("an archive reader error that is not a share refusal is recorded with the generic message", async t => {
  const h = await importFixture(t);
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => response({ bodyBytes: Buffer.from("not a zip") }) } });
  await assert.rejects(backend.importBackup({ principalId: "owner", source: URL_SOURCE }), { message: /not a zip file/ });
  assert.equal((await backend.list({ principalId: "owner" }))[0]?.error, "Archive verification failed. No site was created.");
});
test("the imported site name comes from the archive unless a display name was given", async t => {
  const h = await importFixture(t);
  const first = await h.backend.importBackup({ principalId: "owner", source: await h.backend.upload({ principalId: "owner", archive: h.archive }) });
  const named = await h.backend.importBackup({ principalId: "owner", source: await h.backend.upload({ principalId: "owner", archive: h.archive }), displayName: "My Copy!" });
  const ready = await h.backend.completeOwner({ principalId: "owner", importId: named.importId, adminPassword: OWNER_PASSWORD });
  assert.equal(ready.newSiteName, "my-copy");
  assert.equal(h.registry.get({ principalId: "owner", importId: first.importId }).displayName, "Portable");
});

// Owner setup ---------------------------------------------------------------------------------

test("import verification and owner restore trace their completed work", async t => {
  const h = await importFixture(t), outcomes: Array<{ name: string; failed: boolean }> = [];
  const tracker: Tracker = {
    ...createTracker({}),
    async trace({ name, run }) {
      try { const result = await run({ setOutcome() {} }); outcomes.push({ name, failed: false }); return result; }
      catch (error) { outcomes.push({ name, failed: true }); throw error; }
    },
  };
  const backend = createSiteImportBackend({ ...h.backendPorts, tracker });
  const source = await backend.upload({ principalId: "owner", archive: h.archive });
  const pending = await backend.importBackup({ principalId: "owner", source });
  assert.deepEqual(outcomes, [{ name: "site.import.verify", failed: false }]);
  const ready = await backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD });
  assert.equal(ready.state, "ready");
  assert.deepEqual(outcomes, [{ name: "site.import.verify", failed: false }, { name: "site.import.restore", failed: false }]);
});

test("archive rejection fails the verification trace and preserves failure cleanup", async t => {
  const h = await importFixture(t), outcomes: Array<{ name: string; failed: boolean }> = [];
  const tracker: Tracker = {
    ...createTracker({}),
    async trace({ name, run }) {
      try { const result = await run({ setOutcome() {} }); outcomes.push({ name, failed: false }); return result; }
      catch (error) { outcomes.push({ name, failed: true }); throw error; }
    },
  };
  const backend = createSiteImportBackend({ ...h.backendPorts, tracker });
  const source = await backend.upload({ principalId: "owner", archive: Buffer.from("not a zip") });
  await assert.rejects(backend.importBackup({ principalId: "owner", source }), { message: /not a zip file/ });
  assert.deepEqual(outcomes, [{ name: "site.import.verify", failed: true }]);
  const row = h.registry.list({ principalId: "owner" })[0]!;
  assert.equal(row.status, "failed");
  assert.equal(row.error, "Archive verification failed. No site was created.");
  assert.equal(fs.existsSync(h.registry.stagePath(row)), false);
});

test("site_imported fires exactly once after owner commit, including a repeated completion", async t => {
  const h = await importFixture(t), events: ProductEvent[] = [];
  const tracker = createTracker({ productAnalytics: { capture: event => { events.push(event); }, identify() {} } });
  const backend = createSiteImportBackend({ ...h.backendPorts, tracker });
  const pending = await backend.importBackup({ principalId: "owner", source: await backend.upload({ principalId: "owner", archive: h.archive }) });
  assert.deepEqual(events, []);
  const input = { principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD };
  const ready = await backend.completeOwner(input);
  assert.equal(ready.state, "ready");
  // Warnings are read from the import stage after restore and stored on the import row (2933fbb3f),
  // so they survive the stage's removal and a repeated completion returns the same view exactly.
  assert.deepEqual(ready.warnings, ["Plugin 'custom' isn't code this Tovu recognises. It was imported and kept switched off.", "Skill 'custom' isn't code this Tovu recognises. It was imported and kept switched off.", "Theme 'executable' isn't code this Tovu recognises. It was imported and kept switched off."]);
  assert.deepEqual(await backend.completeOwner(input), ready);
  assert.deepEqual(events, [{ name: "site_imported", userId: "owner", properties: {
    targetSiteId: ready.newSiteId!, operationId: pending.importId, eventId: `import:${pending.importId}`, source: "admin",
  } }]);
});

test("site_imported stays silent when creating the imported site fails", async t => {
  const h = await importFixture(t), events: ProductEvent[] = [];
  const failure = new Error("creation failed");
  const tracker = createTracker({ productAnalytics: { capture: event => { events.push(event); }, identify() {} } });
  const backend = createSiteImportBackend({ ...h.backendPorts, tracker }, { createSite: async () => { throw failure; } });
  const pending = await backend.importBackup({ principalId: "owner", source: await backend.upload({ principalId: "owner", archive: h.archive }) });
  await assert.rejects(backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD }), error => error === failure);
  assert.equal(backend.get({ principalId: "owner", importId: pending.importId }).state, "failed");
  assert.deepEqual(events, []);
});

async function pendingImport(t: test.TestContext) {
  const h = await importFixture(t);
  const pending = await h.backend.importBackup({ principalId: "owner", source: await h.backend.upload({ principalId: "owner", archive: h.archive }) });
  return { h, pending };
}
test("owner setup on a failed import is refused as not awaiting setup", async t => {
  const { h, pending } = await pendingImport(t);
  h.registry.put({ row: { ...h.registry.get({ principalId: "owner", importId: pending.importId }), status: "failed" } });
  await assert.rejects(h.backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD }), { code: "INVALID_STATE", message: "This import is not awaiting owner setup. Import the archive again if it failed or expired." });
});
for (const adminPassword of [undefined, "tovu-dev"]) {
  test(`owner password ${String(adminPassword)} is refused`, async t => {
    const { h, pending } = await pendingImport(t);
    await assert.rejects(h.backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword }), { code: "INVALID_PASSWORD", message: "Choose a new owner password; the development default cannot be used for an import." });
  });
}
test("low sites-home space is refused with the sites-home message", async t => {
  const { h, pending } = await pendingImport(t), space = fs.statfsSync(h.registry.directory);
  t.mock.method(fs, "statfsSync", () => ({ ...space, bavail: 0 }));
  await assert.rejects(h.backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD }), { code: "INSUFFICIENT_STORAGE", message: "Import requires 900 MiB of free space on the sites-home volume." });
  assert.equal(h.backend.get({ principalId: "owner", importId: pending.importId }).state, "failed", "the verified copy does not sit on a full disk for an hour");
  assert.equal(fs.existsSync(h.registry.stagePath(pending)), false);
});
test("an already-aborted owner setup is refused before the row is marked creating, and the verified copy is removed", async t => {
  const { h, pending } = await pendingImport(t);
  await assert.rejects(h.backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD }, { signal: AbortSignal.abort(new Error("owner cancelled")) }), { message: "owner cancelled" });
  const after = h.backend.get({ principalId: "owner", importId: pending.importId });
  assert.equal(after.state, "failed");
  assert.equal(after.error, "The import was stopped. No site was created. Import the archive again.");
  assert.equal(fs.existsSync(h.registry.stagePath(pending)), false);
});
test("a failed site creation is rolled back and recorded", async t => {
  const { h, pending } = await pendingImport(t), failure = new Error("create failed");
  const backend = createSiteImportBackend(h.backendPorts, { createSite: async () => { throw failure; } });
  await assert.rejects(backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD }), error => error === failure);
  const row = backend.get({ principalId: "owner", importId: pending.importId });
  assert.deepEqual([row.state, row.newSiteId, row.error], ["failed", null, "Site creation failed and was rolled back. Import the archive again."]);
  assert.equal(fs.existsSync(h.registry.stagePath(pending)), false);
});
for (const [mode, startSite, error] of [
  ["no admin URL", async () => ({ adminUrl: null, status: "stopped" }), "Site created; start it from Sites to open admin."],
  ["a supervisor error", async () => { throw new Error("boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"); }, "Site created with its owner. Start it from Sites to open admin."],
  ["an admin URL", async () => ({ adminUrl: "http://localhost:1/admin", status: "running" }), undefined],
] as const) {
  test(`a created site started with ${mode} records its start outcome`, async t => {
    const warnings = t.mock.method(console, "warn", () => undefined);
    const { reporter, records } = recordingComposedReporter();
    const { h, pending } = await pendingImport(t);
    const backend = createSiteImportBackend({ ...h.backendPorts, startSite, reporter });
    const ready = await backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD });
    const withoutId = ready.error?.replace(/ \(error ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}\)$/, "");
    assert.deepEqual([ready.state, withoutId, ready.instructions], ["ready", error, "Open adminUrl when available. Imported extensions remain quarantined and need explicit review before activation."]);
    if (mode === "a supervisor error") {
      // Why: Jini 0.7.43 puts fixed words plus an error id on the row and the log line; the supervisor's own message goes to the incident record, redacted.
      assert.match(String(ready.error), /\(error ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}\)$/);
      const warning = warnings.mock.calls.find(call => String(call.arguments[0]).includes("Site created with its owner. Start it from Sites to open admin."));
      assert.ok(warning, "the start failure is logged as fixed words");
      assert.doesNotMatch(JSON.stringify(warning.arguments), /boom|SECRETSECRETSECRETSECRET/);
      assertReporterDiagnostics({ records, operation: "Start imported site", diagnostics: [/boom/] });
      assert.doesNotMatch(JSON.stringify(records), /SECRETSECRETSECRETSECRET/);
    } else assert.deepEqual(records, []);
  });
}
test("a pending import view carries the default setup URL and owner instructions", async t => {
  const { pending } = await pendingImport(t);
  assert.equal(pending.setupUrl, `/api/admin/v1/site-imports/${pending.importId}/owner`);
  assert.equal(pending.instructions, "Open setupUrl while signed in as the importing principal and choose a new owner password privately. The site is unavailable until setup completes.");
});
test("progress reports every stored status in order", async t => {
  const h = await importFixture(t), reports: string[] = [];
  const backend = createSiteImportBackend(h.backendPorts, { report: ({ status }) => reports.push(status) });
  const pending = await backend.importBackup({ principalId: "owner", source: await backend.upload({ principalId: "owner", archive: h.archive }) });
  await backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD });
  // creating: marked, site allocated, restore warnings stored (the third store since 2933fbb3f).
  assert.deepEqual(reports, ["verifying", "needs-owner", "creating", "creating", "creating", "ready", "ready"]);
});
test("a replayed request id returns the original import without starting another", async t => {
  const h = await importFixture(t), upload = await h.backend.upload({ principalId: "owner", archive: h.archive });
  const first = await h.backend.importBackup({ principalId: "owner", source: upload, requestId: "replay" });
  assert.deepEqual(await h.backend.importBackup({ principalId: "owner", source: upload, requestId: "replay" }), first);
  assert.equal((await h.backend.list({ principalId: "owner" })).length, 1);
});
test("a second operation while one holds the import lane is refused as busy", async t => {
  const h = await importFixture(t); let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => { await held; return response({ status: 500 }); } } });
  const first = assert.rejects(backend.importBackup({ principalId: "owner", source: URL_SOURCE }), { code: "DOWNLOAD_FAILED" });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(backend.list({ principalId: "owner" }), { code: "BUSY", message: "Another import is running. Retry after it finishes." });
  release(); await first;
});

test("import credential warnings remain visible after owner setup removes the private stage", async t => {
  const h = await importFixture(t);
  const token = "ghp_" + "z".repeat(36);
  h.db.$client.prepare("UPDATE posts SET body_json = ?").run(JSON.stringify({ text: token }));
  const exported = await h.prepareProductionShare();
  const upload = await h.backend.upload({ principalId: "recipient", archive: exported.archive });
  const pending = await h.backend.importBackup({ principalId: "recipient", source: upload });
  assert.ok(pending.credentialWarnings.some(warning => warning.path === "content.db:posts.body_json"));
  const ready = await h.backend.completeOwner({ principalId: "recipient", importId: pending.importId, adminPassword: OWNER_PASSWORD });
  assert.equal(fs.existsSync(h.registry.stagePath(pending)), false);
  assert.deepEqual(ready.credentialWarnings, pending.credentialWarnings);
  const reopened = createSiteImportBackend(h.backendPorts);
  assert.deepEqual(reopened.get({ principalId: "recipient", importId: pending.importId }).credentialWarnings, pending.credentialWarnings);
  assert.equal(JSON.stringify(ready.credentialWarnings).includes(token), false);
});

test("request replay distinguishes corrected links on one origin while old records keep loading", async t => {
  const h = await importFixture(t);
  let downloads = 0;
  const backend = createSiteImportBackend({ ...h.backendPorts, http: { send: async () => { downloads++; return response({ status: 503 }); } } });
  const input = { principalId: "owner", source: { url: "https://files.example.com/_share/sample-first/site.zip?download=one" }, requestId: "corrected-link" };
  await assert.rejects(backend.importBackup(input), { code: "DOWNLOAD_FAILED" });
  const saved = h.registry.list({ principalId: "owner" })[0]!;
  assert.match(saved.sourceDigest!, /^[a-f0-9]{64}$/);
  assert.deepEqual(saved.source, { url: "https://files.example.com" });
  assert.equal(JSON.stringify(saved).includes("sample-first"), false);
  assert.equal(JSON.stringify(saved).includes("download=one"), false);
  assert.equal((await backend.importBackup(input)).importId, saved.importId);
  await assert.rejects(backend.importBackup({ ...input, source: { url: input.source.url.replace("download=one", "download=two") } }), { code: "REQUEST_CONFLICT" });
  await assert.rejects(backend.importBackup({ ...input, source: { url: input.source.url.replace("sample-first", "sample-corrected") } }), { code: "REQUEST_CONFLICT" });
  assert.equal(downloads, 1);
  const { sourceDigest: _digest, ...legacy } = saved;
  h.registry.put({ row: legacy });
  assert.equal((await backend.importBackup({ ...input, source: { url: "https://files.example.com/older.zip" } })).importId, saved.importId);
  assert.equal(downloads, 1);
});
