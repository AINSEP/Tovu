import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as realFs from "node:fs/promises";
import { createFakeSiteUpdate } from "@jini-ai/devops/deploy";
import { buildSiteUpdateRegistrations, type SiteUpdateToolDeps } from "../tools.js";

/** @file The self-hosted binding: opt-in by environment, no default feed, check-only (no driver this wave), backups over restore points. */

// Every file write made by the binding module is observed, so a marker write without a supervisor cannot hide.
const fileWrites: string[] = [];
mock.module("node:fs/promises", { namedExports: { ...realFs, writeFile: async (file: unknown) => { fileWrites.push(String(file)); } } });
const { bindSiteUpdateRuntime, createHttpJsonGetter } = await import("#src/server/runtime/composition/site-deps/site-update-binding");

const FEED = "https://api.github.com/repos/example-org/example-repo/releases/latest";
const ENV = { TOVU_UPDATE_HOST: "self-hosted", TOVU_UPDATE_FEED_URL: FEED, TOVU_IMAGE_TAG: "v1.2.0" };
const ids = createFakeSiteUpdate({ runningVersion: "1.2.0", latest: { version: "1.3.0", notes: "n" } }).ports.ids;
const base = (env: Record<string, string>, urls: string[] = []) => ({ env, ids, getJson: async ({ url }: { url: string }) => { urls.push(url); return { tag_name: "v1.3.0", body: "n" }; } });

test("without a feed URL there is no runtime and no URL is tried (M2: a built-in default would make this red)", () => {
  const urls: string[] = [];
  for (const env of [{ ...ENV, TOVU_UPDATE_FEED_URL: "" }, { TOVU_UPDATE_HOST: "self-hosted", TOVU_IMAGE_TAG: "v1.2.0" }]) assert.equal(bindSiteUpdateRuntime(base(env, urls)), null);
  assert.deepEqual(urls, []);
});

test("not self-hosted, or no known version: no runtime", () => {
  assert.equal(bindSiteUpdateRuntime(base({ ...ENV, TOVU_UPDATE_HOST: "" })), null);
  assert.equal(bindSiteUpdateRuntime(base({ ...ENV, TOVU_UPDATE_HOST: "desktop" })), null);
  const { TOVU_IMAGE_TAG: _tag, ...noVersion } = ENV;
  assert.equal(bindSiteUpdateRuntime(base(noVersion)), null);
});

test("opted in: version comes from the image tag and the feed reads only the configured URL", async () => {
  const urls: string[] = [];
  const runtime = bindSiteUpdateRuntime(base(ENV, urls));
  assert.ok(runtime);
  assert.equal(await runtime.runningVersion(), "1.2.0");
  assert.deepEqual(await runtime.feed.latestRelease({}), { version: "1.3.0", notes: "n" });
  assert.deepEqual(urls, [FEED]);
  assert.equal(bindSiteUpdateRuntime(base({ ...ENV, TOVU_VERSION: "9.9.9" }))?.runningVersion !== undefined, true);
});

test("a check-only self-hosted installation never writes a target tag or restarts", async () => {
  const restarts: string[] = [];
  // An old caller still handing a restart port over: the check-only branch must neither keep nor call it.
  const runtime = bindSiteUpdateRuntime(base(ENV), { restart: async ({ tag }: { tag: string }) => { restarts.push(tag); } } as never);
  assert.ok(runtime);
  assert.equal("site" in runtime, false, "no apply ports are bound without a driver");
  const deps = (siteUpdateRuntime: SiteUpdateToolDeps["runtime"]) => ({ authorize: async () => undefined, runtime: siteUpdateRuntime });
  const registrations = buildSiteUpdateRegistrations(deps(runtime), { surfaceExchanges: {} } as never);
  assert.deepEqual(registrations.map((r) => r.descriptor.id), ["site_update_check"]);
  const checked = await registrations[0]!.handler({ executionId: "e", principal: { id: "owner-1" }, run: { id: "r" }, input: {}, signal: new AbortController().signal } as never, {} as never) as { available: boolean; latest?: string };
  assert.equal(checked.available, true);
  assert.equal(checked.latest, "1.3.0");
  assert.deepEqual(fileWrites.filter((file) => file.includes("update-target-tag")), [], "boot and a check never write a target tag");
  assert.deepEqual(fileWrites, []);
  assert.deepEqual(restarts, []);
  assert.deepEqual(buildSiteUpdateRegistrations(deps(bindSiteUpdateRuntime(base({}))), {} as never), []);
});

test("the JSON getter throws on a non-2xx answer and parses a 2xx one", async () => {
  const client = (status: number) => ({ send: async () => ({ status, headers: {}, bodyText: "{\"a\":1}" }) });
  assert.deepEqual(await createHttpJsonGetter({ client: client(200) })({ url: FEED }), { a: 1 });
  await assert.rejects(() => createHttpJsonGetter({ client: client(404) })({ url: FEED }), /404/);
});

test("the JSON getter sends one GET with the release-feed headers and forwards the caller's abort signal only when given", async () => {
  const requests: unknown[] = [];
  const client = { send: async ({ request }: { request: unknown }) => { requests.push(request); return { status: 200, headers: {}, bodyText: "{\"b\":2}" }; } };
  const signal = new AbortController().signal;
  const getJson = createHttpJsonGetter({ client });
  assert.deepEqual(await getJson({ url: FEED }, { signal }), { b: 2 });
  assert.deepEqual(await getJson({ url: FEED }), { b: 2 });
  const headers = { accept: "application/vnd.github+json, application/json", "user-agent": "tovu-site-update" };
  assert.deepEqual(requests, [
    { url: FEED, method: "GET", headers, idleTimeoutMs: 10_000, signal },
    { url: FEED, method: "GET", headers, idleTimeoutMs: 10_000 },
  ]);
  assert.equal("signal" in (requests[1] as object), false, "no signal key at all without a caller signal");
});
