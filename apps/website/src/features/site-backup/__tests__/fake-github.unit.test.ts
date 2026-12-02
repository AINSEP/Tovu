import assert from "node:assert/strict";
import test from "node:test";
import { FakeGitHub } from "./fixtures/fake-github.js";
import type { HttpRequest, HttpResponse } from "../../../platform/http/index.js";

function send({ github, method, route, body }: {
  github: FakeGitHub; method: HttpRequest["method"]; route: string; body?: unknown;
}, _optional = {}): Promise<HttpResponse> {
  return github.send({ method, url: "https://api.github.com/repos/octo/backups" + route,
    headers: {}, timeoutMs: 1000, body: body === undefined ? undefined : JSON.stringify(body) });
}

test("the GitHub fixture rejects and records unsupported methods, branches and repositories", async () => {
  const github = new FakeGitHub();
  const wrongRequests: HttpRequest[] = [
    { method: "DELETE", url: "https://api.github.com/repos/octo/backups/git/refs/heads/main", headers: {}, timeoutMs: 1000 },
    { method: "GET", url: "https://api.github.com/repos/octo/backups/git/ref/heads/other", headers: {}, timeoutMs: 1000 },
    { method: "GET", url: "https://api.github.com/repos/other/backups", headers: {}, timeoutMs: 1000 },
  ];
  for (const request of wrongRequests) {
    assert.deepEqual(await github.send(request), { status: 599, headers: {}, bodyText: '{"message":"unexpected request"}' });
  }
  assert.deepEqual(github.calls, wrongRequests);
  assert.deepEqual(github.unexpected, [
    "DELETE /git/refs/heads/main", "GET /git/ref/heads/other", "GET /repos/other/backups",
  ]);
  assert.deepEqual([...github.files], [["README.md", Buffer.from("Outside the backup folder")]]);
});

test("tree grafts replace an exact path and its descendants, preserve prefix neighbours and publish only after a successful ref update", async () => {
  const github = new FakeGitHub();
  github.files.set("demo-site", Buffer.from("old exact entry"));
  github.files.set("demo-site/old.txt", Buffer.from("stale descendant"));
  github.files.set("demo-site-old/keep.txt", Buffer.from("prefix neighbour"));
  const before = new Map(github.files);
  assert.equal((await send({ github, method: "GET", route: "/git/commits/tip-1" })).status, 200);
  const folder = await send({ github, method: "POST", route: "/git/trees", body: { tree: [
    { path: "new.txt", type: "blob", content: "new contents" },
  ] } });
  assert.deepEqual(JSON.parse(folder.bodyText), { sha: "new-tree-1" });
  const root = await send({ github, method: "POST", route: "/git/trees", body: {
    base_tree: "tree-of-tip-1", tree: [{ path: "demo-site", type: "tree", sha: "new-tree-1" }],
  } });
  assert.deepEqual(JSON.parse(root.bodyText), { sha: "new-tree-2" });
  assert.equal((await send({ github, method: "POST", route: "/git/commits", body: {
    parents: ["tip-1"], tree: "new-tree-2", message: "Reviewed backup",
  } })).status, 201);
  assert.deepEqual(github.files, before, "creating a tree and commit must not activate it");
  github.state.patchStatus = 409;
  assert.deepEqual(await send({ github, method: "PATCH", route: "/git/refs/heads/main", body: { sha: "new-commit" } }),
    { status: 409, headers: {}, bodyText: '{"message":"Update is not a fast forward"}' });
  assert.deepEqual(github.files, before);
  assert.equal(github.state.tip, "tip-1");
  github.state.patchStatus = 200;
  assert.equal((await send({ github, method: "PATCH", route: "/git/refs/heads/main", body: { sha: "new-commit", force: false } })).status, 200);
  assert.deepEqual(github.files, new Map([
    ["README.md", Buffer.from("Outside the backup folder")],
    ["demo-site-old/keep.txt", Buffer.from("prefix neighbour")], ["demo-site/new.txt", Buffer.from("new contents")],
  ]));
  assert.equal(github.state.tip, "new-commit");
  assert.deepEqual(github.unexpected, []);
});

test("the GitHub fixture refuses unknown trees, missing blobs and mixed inline/blob entries", async () => {
  const github = new FakeGitHub();
  const badTrees = [
    { body: { base_tree: "missing", tree: [] }, message: /^base tree must exist/ },
    { body: { tree: [{ path: "folder", type: "tree", sha: "missing" }] }, message: /^subtree must exist/ },
    { body: { tree: [{ path: "file", type: "blob", sha: "blob-99" }] }, message: /^referenced blob must exist/ },
    { body: { tree: [{ path: "file", type: "blob", content: "inline", sha: "blob-1" }] },
      message: /^an inline entry carries content OR a sha, never both/ },
  ];
  for (const { body, message } of badTrees) {
    await assert.rejects(send({ github, method: "POST", route: "/git/trees", body }),
      { name: "AssertionError", code: "ERR_ASSERTION", message });
  }
  assert.deepEqual(github.blobContents, []);
  assert.deepEqual([...github.files], [["README.md", Buffer.from("Outside the backup folder")]]);
  assert.equal(github.state.tip, "tip-1");
});

test("UTF-8 and base64 blobs retain exact bytes and failed blob attempts leave no stored data or in-flight count", async () => {
  const github = new FakeGitHub();
  const failure = new Error("transport failed");
  github.blobFaults.push({ status: 429, headers: { "retry-after": "3" }, message: "slow down" }, { throws: failure });
  const request = { github, method: "POST" as const, route: "/git/blobs", body: { content: "héllo", encoding: "utf-8" } };
  assert.deepEqual(await send(request), { status: 429, headers: { "retry-after": "3" }, bodyText: '{"message":"slow down"}' });
  await assert.rejects(send(request), error => error === failure);
  assert.deepEqual(github.blobContents, []);
  assert.equal(github.blobsInFlight, 0);
  assert.deepEqual(JSON.parse((await send(request)).bodyText), { sha: "blob-1" });
  assert.deepEqual(JSON.parse((await send({ github, method: "POST", route: "/git/blobs",
    body: { content: "AP8B", encoding: "base64" } })).bodyText), { sha: "blob-2" });
  assert.deepEqual(github.blobContents, [Buffer.from("héllo"), Buffer.from([0, 255, 1])]);
  assert.equal(github.blobsInFlight, 0);
  assert.equal(github.maxBlobsInFlight, 1);
});
