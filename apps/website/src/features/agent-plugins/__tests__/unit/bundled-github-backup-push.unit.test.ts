import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";

import { buildAuthorizationHeader } from "@jini-ai/integrations/credentialed-http";
import type { CustomProviderConnectionInput } from "#src/features/custom-credentials/types";
import { createSourceControlProviderKit } from "@jini-ai/devops/source-control/site/provider-kit";
import { sourceControlKitHost } from "#src/features/source-control/provider-kit-host";
import type { CommitBackupTreeInput, SourceControlProviderOperations } from "@jini-ai/devops/source-control/site/provider-module";
import type { HttpClientPort, HttpRequest, HttpResponse } from "#src/platform/http/index";

import { loadSourceControlProviderRegistryFromSource } from "#src/features/source-control/provider-registry";
import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";

const GITHUB_PACKAGE_ROOT = agentPluginSourceDir({ pluginId: "github" });
const registry = await loadSourceControlProviderRegistryFromSource({ pluginId: "github", packageRoot: GITHUB_PACKAGE_ROOT });

/** Every retry wait the provider asked for, in order; no test ever really sleeps. */
let sleeps: number[] = [];
test.beforeEach(() => {
  sleeps = [];
});

/** The bundled `github` plugin's provider over `httpClient`, built with the real kit and a sleep
 *  that only records. */
function githubProvider(httpClient: HttpClientPort): SourceControlProviderOperations {
  const loaded = registry.get({ providerId: "github" });
  if (!loaded) throw new Error(`github provider did not load: ${registry.refusals.join("; ")}`);
  return loaded.module.create({ kit: createSourceControlProviderKit({ host: sourceControlKitHost() }, { httpClient, sleep: async (ms) => void sleeps.push(ms) }) });
}

/** Core hands the provider the `Authorization` header it built from the saved connection. */
function withAuthorization<T extends { connection: CustomProviderConnectionInput }>(input: T): Omit<T, "connection"> & { authorization: string } {
  const { connection, ...rest } = input;
  return { ...rest, authorization: buildAuthorizationHeader({ connection, schemes: [] }) };
}

const inspectBackupRepository = (deps: { httpClient: HttpClientPort }, input: Omit<Parameters<SourceControlProviderOperations["inspectBackupRepository"]>[0], "authorization"> & { connection: CustomProviderConnectionInput }) =>
  githubProvider(deps.httpClient).inspectBackupRepository(withAuthorization(input));
const uploadBackupBlob = (deps: { httpClient: HttpClientPort }, target: { baseUrl: string; connection: CustomProviderConnectionInput; owner: string; repo: string }, file: { path: string; content: Uint8Array }) =>
  githubProvider(deps.httpClient).uploadBackupBlob(withAuthorization(target), file);
const commitBackupTree = (deps: { httpClient: HttpClientPort }, input: Omit<CommitBackupTreeInput, "authorization"> & { connection: CustomProviderConnectionInput }) =>
  githubProvider(deps.httpClient).commitBackupTree(withAuthorization(input));

/**
 * @file `github-push.ts`'s proof — every call goes through an order-verifying fake `HttpClientPort`
 * (the same discipline `custom-credentials/__tests__/github-write-files.unit.test.ts` uses); nothing
 * here ever reaches GitHub.
 */

type Step = { match: RegExp; method?: string; status: number; json?: unknown; bodyText?: string; headers?: Record<string, string>; throws?: Error };

class SequentialFakeHttpClient implements HttpClientPort {
  readonly calls: HttpRequest[] = [];
  private readonly remaining: Step[];
  constructor(steps: Step[]) {
    this.remaining = [...steps];
  }
  async send(request: HttpRequest): Promise<HttpResponse> {
    this.calls.push(request);
    const step = this.remaining.shift();
    if (!step) throw new Error(`unexpected send(): ${request.method} ${request.url}`);
    if (!step.match.test(request.url)) throw new Error(`send() ${request.method} ${request.url} did not match ${step.match}`);
    if (step.method !== undefined && step.method !== request.method) throw new Error(`send() ${request.url} expected ${step.method}, got ${request.method}`);
    if (step.throws) throw step.throws;
    return { status: step.status, headers: step.headers ?? {}, bodyText: step.bodyText ?? JSON.stringify(step.json ?? {}) };
  }
  remainingCount(): number {
    return this.remaining.length;
  }
}

const TARGET = { baseUrl: "https://api.github.com", connection: { token: "ghp_fake_never_real" }, owner: "octo", repo: "backups" };
const PRIVATE_REPO = { private: true, visibility: "private", default_branch: "main", html_url: "https://github.com/octo/backups", permissions: { push: true } };

test("backup HTTP fixture rejects extra calls, wrong URLs, and wrong methods independently", async () => {
  const request: HttpRequest = { method: "GET", url: "https://api.github.com/expected", headers: {}, timeoutMs: 1_234 };
  const exhausted = new SequentialFakeHttpClient([]);
  await assert.rejects(exhausted.send(request), { name: "Error", message: "unexpected send(): GET https://api.github.com/expected" });
  const wrongUrl = new SequentialFakeHttpClient([{ match: /\/expected$/, method: "GET", status: 200 }]);
  await assert.rejects(wrongUrl.send({ ...request, url: "https://api.github.com/wrong" }), {
    name: "Error", message: "send() GET https://api.github.com/wrong did not match /\\/expected$/",
  });
  const wrongMethod = new SequentialFakeHttpClient([{ match: /\/expected$/, method: "POST", status: 200 }]);
  await assert.rejects(wrongMethod.send(request), {
    name: "Error", message: "send() https://api.github.com/expected expected POST, got GET",
  });
  assert.deepEqual(exhausted.calls, [request]);
  assert.equal(wrongUrl.remainingCount(), 0);
  assert.equal(wrongMethod.remainingCount(), 0);
});

test("backup HTTP fixture preserves raw text and headers, copies its queue, and defaults absent JSON", async () => {
  const steps: Step[] = [
    { match: /\/expected$/, status: 202, bodyText: "", json: { ignored: true }, headers: { "retry-after": "9" } },
    { match: /\/expected$/, method: "POST", status: 201 },
  ];
  const client = new SequentialFakeHttpClient(steps);
  steps.length = 0;
  const first: HttpRequest = { method: "GET", url: "https://api.github.com/expected", headers: {}, timeoutMs: 1_234 };
  const second: HttpRequest = { ...first, method: "POST", body: "backup content" };
  assert.deepEqual(await client.send(first), { status: 202, headers: { "retry-after": "9" }, bodyText: "" });
  assert.equal(client.remainingCount(), 1);
  assert.deepEqual(await client.send(second), { status: 201, headers: {}, bodyText: "{}" });
  assert.deepEqual(client.calls, [first, second]);
  assert.equal(client.remainingCount(), 0);
});

function bodyOf(request: HttpRequest): Record<string, unknown> {
  assert.ok(request.body !== undefined, "a captured JSON write must include its body");
  return JSON.parse(Buffer.from(request.body).toString("utf8")) as Record<string, unknown>;
}

test("backup request decoder refuses a missing write body rather than inventing an empty object", () => {
  const request: HttpRequest = { method: "POST", url: "https://api.github.com/expected", headers: {}, timeoutMs: 1_234 };
  assert.throws(() => bodyOf(request), { name: "AssertionError", message: "a captured JSON write must include its body" });
  assert.deepEqual(bodyOf({ ...request, body: '{"sha":"recorded","force":false}' }), { sha: "recorded", force: false });
});

// ---------------------------------------------------------------------------
// inspectBackupRepository
// ---------------------------------------------------------------------------

test("a private repo: resolves the default branch, its tip and tree, and whether the backup folder already exists", async () => {
  const client = new SequentialFakeHttpClient([
    { match: /\/repos\/octo\/backups$/, method: "GET", status: 200, json: PRIVATE_REPO },
    { match: /\/git\/ref\/heads\/main$/, method: "GET", status: 200, json: { object: { sha: "tip-sha" } } },
    { match: /\/git\/commits\/tip-sha$/, method: "GET", status: 200, json: { tree: { sha: "tree-sha" } } },
    { match: /\/contents\/sites\/demo\?ref=main$/, method: "GET", status: 200, json: [{ name: "tovu-backup.json" }] },
  ]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "sites/demo" });
  assert.deepEqual(result, {
    ok: true,
    state: { branch: "main", parentCommitSha: "tip-sha", baseTreeSha: "tree-sha", htmlUrl: "https://github.com/octo/backups", folderExists: true },
  });
  assert.equal(client.remainingCount(), 0);
  assert.ok(client.calls.every((c) => c.method === "GET"), "inspection is read-only");
  for (const call of client.calls) {
    assert.equal(call.headers.Authorization, "Bearer ghp_fake_never_real");
    assert.equal(Buffer.from(call.body ?? "").toString("utf8").includes(TARGET.connection.token), false);
  }
});

test("a PUBLIC repo is refused before any branch lookup, and the message says why (user data would be exposed)", async () => {
  const client = new SequentialFakeHttpClient([
    { match: /\/repos\/octo\/backups$/, status: 200, json: { ...PRIVATE_REPO, private: false, visibility: "public" } },
  ]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "repo-not-private");
  assert.match(result.message, /public/);
  assert.match(result.message, /members|form submissions/);
  assert.equal(client.calls.length, 1);
});

test("an 'internal' (enterprise-wide) repo is refused too — private is the only accepted visibility", async () => {
  const client = new SequentialFakeHttpClient([{ match: /\/repos\/octo\/backups$/, status: 200, json: { ...PRIVATE_REPO, visibility: "internal" } }]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "repo-not-private");
});

test("a repo the token cannot push to is refused up front", async () => {
  const client = new SequentialFakeHttpClient([{ match: /\/repos\/octo\/backups$/, status: 200, json: { ...PRIVATE_REPO, permissions: { push: false } } }]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "no-push-permission");
});

test("an unknown repo is 'repo-not-found', naming it", async () => {
  const client = new SequentialFakeHttpClient([{ match: /\/repos\/octo\/backups$/, status: 404, json: { message: "Not Found" } }]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "repo-not-found");
  assert.match(result.message, /octo\/backups/);
});

test("an empty repository (GitHub answers 409 on the ref) says to add a first commit, rather than a raw provider error", async () => {
  const client = new SequentialFakeHttpClient([
    { match: /\/repos\/octo\/backups$/, status: 200, json: PRIVATE_REPO },
    { match: /\/git\/ref\/heads\/main$/, status: 409, json: { message: "Git Repository is empty." } },
  ]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "repo-empty");
  assert.match(result.message, /README/);
});

test("a named branch that does not exist is 'branch-not-found' (never created)", async () => {
  const client = new SequentialFakeHttpClient([
    { match: /\/repos\/octo\/backups$/, status: 200, json: PRIVATE_REPO },
    { match: /\/git\/ref\/heads\/backups$/, status: 404, json: {} },
  ]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, branch: "backups", folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "branch-not-found");
});

test("a backup folder that exists as a FILE on the branch is refused rather than replaced", async () => {
  const client = new SequentialFakeHttpClient([
    { match: /\/repos\/octo\/backups$/, status: 200, json: PRIVATE_REPO },
    { match: /\/git\/ref\/heads\/main$/, status: 200, json: { object: { sha: "tip-sha" } } },
    { match: /\/git\/commits\/tip-sha$/, status: 200, json: { tree: { sha: "tree-sha" } } },
    { match: /\/contents\/demo\?ref=main$/, status: 200, json: { type: "file", name: "demo" } },
  ]);
  const result = await inspectBackupRepository({ httpClient: client }, { ...TARGET, folder: "demo" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "folder-is-file");
});

// ---------------------------------------------------------------------------
// uploadBackupBlob — binary content, base64 on the wire
// ---------------------------------------------------------------------------

test("binary bytes (NUL, 0xFF, invalid UTF-8) are sent base64-encoded byte-for-byte, and the sha256 is recorded", async () => {
  const bytes = new Uint8Array([0x00, 0xff, 0xfe, 0x80, 0x53, 0x51, 0x4c]);
  const client = new SequentialFakeHttpClient([{ match: /\/git\/blobs$/, method: "POST", status: 201, json: { sha: "blob-sha" } }]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "database/content.db", content: bytes });
  assert.equal(result.ok, true);
  const body = bodyOf(client.calls[0]!);
  assert.equal(body.encoding, "base64");
  assert.deepEqual([...Buffer.from(body.content as string, "base64")], [...bytes]);
  assert.equal(result.blob.blobSha, "blob-sha");
  assert.equal(result.blob.bytes, 7);
  assert.match(result.blob.sha256, /^[0-9a-f]{64}$/);
  assert.equal(result.blob.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(client.calls[0]!.headers.Authorization, "Bearer ghp_fake_never_real", "the token goes only in the header");
  assert.equal(JSON.stringify(body).includes(TARGET.connection.token), false);
});

// ---------------------------------------------------------------------------
// commitBackupTree — folder replaced, rest of repo inherited, non-force ref update
// ---------------------------------------------------------------------------

const BLOBS = [
  { path: "tovu-backup.json", blobSha: "b-manifest", bytes: 10, sha256: "1".repeat(64) },
  { path: "database/content.db", blobSha: "b-db", bytes: 6, sha256: "2".repeat(64) },
];

function commitSteps(refStatus: number): Step[] {
  return [
    { match: /\/git\/trees$/, method: "POST", status: 201, json: { sha: "folder-tree" } },
    { match: /\/git\/trees$/, method: "POST", status: 201, json: { sha: "root-tree" } },
    { match: /\/git\/commits$/, method: "POST", status: 201, json: { sha: "new-commit" } },
    { match: /\/git\/refs\/heads\/main$/, method: "PATCH", status: refStatus, json: refStatus === 422 ? { message: "Update is not a fast forward" } : { object: { sha: "new-commit" } } },
  ];
}

const COMMIT_INPUT = {
  ...TARGET,
  branch: "main",
  folder: "sites/demo",
  commitMessage: "Tovu site backup",
  parentCommitSha: "tip-sha",
  baseTreeSha: "tree-sha",
  htmlUrl: "https://github.com/octo/backups",
  entries: BLOBS,
};

test("the folder becomes a fresh tree (stale files inside it disappear) grafted onto the branch's tree (everything else kept), committed on the planned parent, ref moved WITHOUT force", async () => {
  const client = new SequentialFakeHttpClient(commitSteps(200));
  const result = await commitBackupTree({ httpClient: client }, COMMIT_INPUT);
  assert.deepEqual(result, { ok: true, commitSha: "new-commit", commitUrl: "https://github.com/octo/backups/commit/new-commit" });

  const folderTree = bodyOf(client.calls[0]!);
  assert.equal("base_tree" in folderTree, false, "the folder's own tree must not inherit its previous contents");
  assert.deepEqual(folderTree.tree, [
    { path: "tovu-backup.json", mode: "100644", type: "blob", sha: "b-manifest" },
    { path: "database/content.db", mode: "100644", type: "blob", sha: "b-db" },
  ]);

  const rootTree = bodyOf(client.calls[1]!);
  assert.equal(rootTree.base_tree, "tree-sha", "everything outside the folder is inherited unchanged");
  assert.deepEqual(rootTree.tree, [{ path: "sites/demo", mode: "040000", type: "tree", sha: "folder-tree" }]);

  const commit = bodyOf(client.calls[2]!);
  assert.deepEqual(commit, { message: "Tovu site backup", tree: "root-tree", parents: ["tip-sha"] });

  const ref = bodyOf(client.calls[3]!);
  assert.deepEqual(ref, { sha: "new-commit" });
  assert.equal("force" in ref, false, "never a force push");
  for (const call of client.calls) {
    assert.equal(call.headers.Authorization, "Bearer ghp_fake_never_real");
    assert.equal(Buffer.from(call.body ?? "").toString("utf8").includes(TARGET.connection.token), false);
  }
});

test("a branch that moved since the plan (GitHub 422 on the ref update) is a clear divergence error, never overwritten", async () => {
  const client = new SequentialFakeHttpClient(commitSteps(422));
  const result = await commitBackupTree({ httpClient: client }, COMMIT_INPUT);
  assert.equal(result.ok, false);
  assert.equal(result.code, "diverged");
  assert.match(result.message, /moved/);
  assert.equal(client.calls.filter((c) => c.method === "PATCH").length, 1, "exactly one attempt — no retry with force");
});

for (const status of [401, 422]) {
  test(`blob upload: GitHub ${status} is a provider-error with the provider message`, async () => {
    const client = new SequentialFakeHttpClient([{ match: /\/repos\/octo\/backups\/git\/blobs$/, method: "POST", status, json: { message: "Blob upload refused" } }]);
    const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "database/content.db", content: new Uint8Array([1, 2]) });
    assert.equal(result.ok, false);
    assert.equal(result.ok, false, "blob upload must fail");
    assert.equal(result.code, "provider-error");
    assert.match(result.message, /Blob upload refused/);
    assert.equal(client.calls.length, 1);
    assert.equal(client.remainingCount(), 0);
  });
}

test("blob upload: a non-JSON success response is a provider-error, never a recorded blob", async () => {
  const client = new SequentialFakeHttpClient([{ match: /\/repos\/octo\/backups\/git\/blobs$/, method: "POST", status: 201, bodyText: "<html>upstream failure</html>" }]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "database/content.db", content: new Uint8Array([0, 255]) });
  assert.deepEqual(result, { ok: false, code: "provider-error", message: "GitHub returned a non-JSON response." });
  assert.equal(client.calls.length, 1);
  assert.equal(client.remainingCount(), 0);
});

// ---------------------------------------------------------------------------
// Large backups (2026-10-06: a 212 MiB backup timed out on its first blob, live)
// ---------------------------------------------------------------------------

const BLOB_URL = /\/repos\/octo\/backups\/git\/blobs$/;
const BLOB_OK: Step = { match: BLOB_URL, method: "POST", status: 201, json: { sha: "blob-sha" } };
const TIMED_OUT = new Error("request timed out after 120000ms");

test("every backup request asks for a 2-minute idle budget, not the 30 s a file write uses", async () => {
  const client = new SequentialFakeHttpClient([BLOB_OK]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "database/content.db", content: new Uint8Array([0, 1]) });
  assert.equal(result.ok, true);
  assert.equal(client.calls[0]!.timeoutMs, 120_000);
});

test("blob upload: a 502 and then a network timeout are retried with doubling backoff, and the third try's blob is recorded", async () => {
  const client = new SequentialFakeHttpClient([
    { match: BLOB_URL, method: "POST", status: 502, json: { message: "Server Error" } },
    { match: BLOB_URL, method: "POST", status: 0, throws: TIMED_OUT },
    BLOB_OK,
  ]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "uploads/big.mp4", content: new Uint8Array([7]) });
  assert.equal(result.ok, true);
  assert.equal(client.calls.length, 3);
  assert.deepEqual(sleeps, [2_000, 4_000]);
  assert.equal(client.calls[2]!.body, client.calls[0]!.body, "the retry re-sends the same blob");
});

test("a secondary rate limit (403 with retry-after) waits exactly what GitHub asked, then retries", async () => {
  const client = new SequentialFakeHttpClient([
    { match: BLOB_URL, method: "POST", status: 403, headers: { "retry-after": "7" }, json: { message: "You have exceeded a secondary rate limit." } },
    BLOB_OK,
  ]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "themes/a.png", content: new Uint8Array([1]) });
  assert.equal(result.ok, true);
  assert.deepEqual(sleeps, [7_000]);
});

test("a secondary rate limit named only in the 403 body waits a minute; a 429 is a rate limit too", async () => {
  const client = new SequentialFakeHttpClient([
    { match: BLOB_URL, method: "POST", status: 403, json: { message: "You have exceeded a secondary rate limit. Please wait a few minutes." } },
    { match: BLOB_URL, method: "POST", status: 429, json: { message: "Too many requests" } },
    BLOB_OK,
  ]);
  assert.equal((await uploadBackupBlob({ httpClient: client }, TARGET, { path: "a.bin", content: new Uint8Array([1]) })).ok, true);
  assert.deepEqual(sleeps, [60_000, 60_000]);
});

test("a plain 403 (no rate-limit sign) is final: one request, no wait", async () => {
  const client = new SequentialFakeHttpClient([{ match: BLOB_URL, method: "POST", status: 403, json: { message: "Resource not accessible by personal access token" } }]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "a.bin", content: new Uint8Array([1]) });
  assert.equal(result.ok, false);
  assert.equal(client.calls.length, 1);
  assert.deepEqual(sleeps, []);
});

test("a host asking to wait longer than 10 minutes (an hourly limit) is reported, not slept on", async () => {
  const client = new SequentialFakeHttpClient([{ match: BLOB_URL, method: "POST", status: 403, headers: { "retry-after": "3600" }, json: { message: "You have exceeded a secondary rate limit." } }]);
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "a.bin", content: new Uint8Array([1]) });
  assert.equal(result.ok, false);
  assert.match(result.message, /secondary rate limit/);
  assert.deepEqual(sleeps, []);
});

test("a persistently failing host gets 5 attempts in all, then the last failure is returned", async () => {
  const client = new SequentialFakeHttpClient(Array.from({ length: 5 }, (): Step => ({ match: BLOB_URL, method: "POST", status: 503, json: { message: "Service Unavailable" } })));
  const result = await uploadBackupBlob({ httpClient: client }, TARGET, { path: "a.bin", content: new Uint8Array([1]) });
  assert.equal(result.ok, false);
  assert.equal(result.code, "provider-error");
  assert.match(result.message, /Service Unavailable/);
  assert.equal(client.remainingCount(), 0);
  assert.deepEqual(sleeps, [2_000, 4_000, 8_000, 16_000]);
});

test("a write a file-writer makes is never retried: custom_credential_write_files keeps one attempt and 30 s", async () => {
  const client = new SequentialFakeHttpClient([{ match: /\/git\/ref\/heads\/main$/, method: "GET", status: 502, json: { message: "Server Error" } }]);
  const result = await githubProvider(client).planFileWrite({ ...withAuthorization(TARGET), branch: "main", files: [{ path: "a.txt", content: "x" }] });
  assert.equal(result.ok, false);
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0]!.timeoutMs, 30_000);
  assert.deepEqual(sleeps, []);
});

test("small text files ride inline in the tree request; a large folder is built over chained base_tree requests of at most 300 entries", async () => {
  const entries = Array.from({ length: 650 }, (_, i) => ({ path: `themes/t/f${i}.css`, text: `/* ${i} */`, bytes: `/* ${i} */`.length, sha256: "3".repeat(64) }));
  const client = new SequentialFakeHttpClient([
    { match: /\/git\/trees$/, method: "POST", status: 201, json: { sha: "folder-1" } },
    { match: /\/git\/trees$/, method: "POST", status: 201, json: { sha: "folder-2" } },
    { match: /\/git\/trees$/, method: "POST", status: 201, json: { sha: "folder-3" } },
    ...commitSteps(200).slice(1),
  ]);
  const result = await commitBackupTree({ httpClient: client }, { ...COMMIT_INPUT, entries: [BLOBS[1]!, ...entries] });
  assert.equal(result.ok, true);
  const trees = client.calls.slice(0, 3).map(bodyOf) as { base_tree?: string; tree: Record<string, unknown>[] }[];
  assert.deepEqual(trees.map((t) => t.base_tree), [undefined, "folder-1", "folder-2"]);
  assert.deepEqual(trees.map((t) => t.tree.length), [300, 300, 51]);
  assert.deepEqual(trees[0]!.tree[0], { path: "database/content.db", mode: "100644", type: "blob", sha: "b-db" });
  assert.deepEqual(trees[0]!.tree[1], { path: "themes/t/f0.css", mode: "100644", type: "blob", content: "/* 0 */" });
  assert.deepEqual(bodyOf(client.calls[3]!).tree, [{ path: "sites/demo", mode: "040000", type: "tree", sha: "folder-3" }]);
});
