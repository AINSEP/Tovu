import { resolvePublishHistoryListLimit } from '@tovu/contracts/publish-history-list-limit';
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import express from "express";
import { createPublishSiteContext, registerAdminPublishTriggerRoute, registerAdminPublishDestinationsRoute } from "#src/server/runtime/composition/admin-http/site-publish";
import { startTestServer } from "../helpers/http-test-server.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "../helpers/http-test-server.js";
import type { RouteDeps } from "../../routes/types.js";
import { buildStaticPublishRegistrations } from "#src/features/deployments/publish-agent-tools";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { bundledDeployEnvVars } from "#src/features/deployments/deploy-targets/__tests__/bundled-deploy-targets.fixture";
import { processComposedBundledSourceRoot } from "#src/features/agent-plugins/__tests__/fixtures/bundled-source-root";
import type { DeployTargetCreateContext, HostDeployPublishInput, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { set as setSetting } from "@jini-ai/core/settings";
import { SITE_CONSENT_NAMESPACE } from "@jini-ai/cookie-consent/site/config";
import { InMemoryPublishHistoryStore } from "@jini-ai/devops/deploy/site/static-publish/publish-history";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Admin Deployment panel → publish-to-GitHub-Pages/Vercel — `POST`/`GET /api/admin/v1/
 * workspaces/:workspaceId/system/publish`. Same bare-principal-vs-owner + workspace-id-404 shape as
 * `export-site-route.test.ts`, whose header this file's own module-level setup mirrors closely.
 *
 * `RouteDeps.publishOutputRootDir` is pointed at a throwaway temp directory for this whole file
 * (via {@link testRouteDeps} below — the adapter's own knob, `static-publish/adapter.ts`'s
 * `publishOutputDir`) so the underlying export never writes into the checked-out repo. This suite
 * deliberately never sets any env var a bundled host's descriptor names — per the brief, these tests must not hit real GitHub or Vercel,
 * and an absent credential is exactly what makes that true structurally: `publishStaticSite`
 * returns `NO_CREDENTIALS_CONFIGURED` before ever constructing a real `DeployTarget`, so the
 * "success" trigger+poll test below reaches a genuine, fully-exercised terminal state (auth, body
 * validation, the run slot, a REAL export against the hermetic fixture) without any external
 * network call.
 *
 * The route (`publish-site.ts`) always composes its credential source over real `process.env` — it
 * has no `env` override to inject the way the lower-level `credentials.unit.test.ts` does for
 * `createEnvPublishCredentialSource` directly — so hermeticity here can only come from clearing every
 * alias in real `process.env`. This file used to hardcode that as `delete process.env.GITHUB_TOKEN`/
 * `VERCEL_TOKEN` alone; once `credentials.ts` grew alias lists (`GH_TOKEN`/`GITHUB_ACCESS_TOKEN`,
 * `VERCEL_ACCESS_TOKEN`, `NETLIFY_ACCESS_TOKEN`/`NETLIFY_AUTH_TOKEN`, `CLOUDFLARE_API_TOKEN`,
 * commit 5b035a93 and its predecessor 76b0705d) that hardcoded pair silently stopped covering the
 * real alias set — a `GITHUB_ACCESS_TOKEN`/`NETLIFY_ACCESS_TOKEN`/`CLOUDFLARE_API_TOKEN` left set in
 * the host shell then reads as "configured" here even though this suite never set it. Iterating
 * the bundled deploy descriptors' `env` blocks (what `credentials.ts` reads a token from) keeps this
 * file's isolation from ever drifting behind that list again.
 *
 * `currentRun` (the route module's own process-local run slot, independent of `export-site.ts`'s)
 * is shared mutable state across every test in this FILE — tests are ordered so each one's
 * precondition holds given only this file's own prior tests, same discipline
 * `export-site-route.test.ts` already established.
 */

const publishOutputDir = mkdtempSync(path.join(tmpdir(), "tovu-publish-route-test-"));
for (const envVar of await bundledDeployEnvVars()) delete process.env[envVar];
// The hosting plugins ship from @jini-ai/agent-plugins, not content/agent-plugins, so the app reads the
// composed bundle the build ships (as `npm run dev` does) rather than finding no publish targets.
process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR ??= await processComposedBundledSourceRoot();

const PUBLISH_PATH = "system/publish";

/** The hermetic fixture, with `publishOutputRootDir` redirected off the checked-out repo —
 *  `publishStaticSite` reads this `RouteDeps` field instead of `process.env.TOVU_PUBLISH_DIR`
 *  (adapter.ts no longer reads env vars at all). Defaults to this file's own shared throwaway temp
 *  dir; the two "concurrent trigger" tests below pass their OWN per-test dir instead, since they
 *  need a directory that outlives only that one test. */
function testRouteDeps(publishOutputRootDir: string = publishOutputDir): ReturnType<typeof createRouteDeps> {
  return { ...createRouteDeps(), publishOutputRootDir };
}

/** Restores an env var to exactly what it was, INCLUDING "it was unset" — `process.env.X = undefined`
 *  stores the literal string `"undefined"`, which `createEnvPublishCredentialSource` then reads as a
 *  perfectly good token. That leak made every later test in this file resolve a credential and
 *  attempt a real provider call (found 2026-09-20 while adding the credentialId tests below, which
 *  settled `PROVIDER_ERROR` instead of `NO_CREDENTIALS_CONFIGURED` for exactly this reason). */
function restoreEnvVar(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

function providerBarrier() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  return {
    enter,
    release,
    held,
    async waitUntilEntered() {
      let timer!: ReturnType<typeof setTimeout>;
      try {
        await Promise.race([entered, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("publish never reached the provider barrier")), 10_000);
        })]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function loginAsBarePrincipal(deps: RouteDeps, baseUrl: string): Promise<string> {
  await deps.identityReady;
  const bareId = "bare-principal-publish-site";
  await deps.principalRepo.save({
    id: bareId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "No Grants",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: bareId,
    workspaceId: deps.workspaceId,
    username: "bare-publish-site",
    passwordHash: await deps.passwordHasher.hash({ password: "bare-pw" }),
  });

  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "bare-publish-site", password: "bare-pw" }),
  });
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie")?.split(";")[0] ?? "";
}

test("publish-site: an unauthorized principal (no grants) gets 403 on both the trigger and the status poll", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginAsBarePrincipal(deps, baseUrl);

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(trigger.status, 403);

  const status = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal(status.status, 403);
});

test("publish-site: a mismatched workspaceId in the URL 404s on both routes", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-the-real-workspace/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(trigger.status, 404);

  const status = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-the-real-workspace/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal(status.status, 404);
});

test("publish-site: the status poll starts idle before any trigger has run in this process", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { status: "idle", startedAtIso: null, finishedAtIso: null, target: null });
});

test("publish-site: a malformed trigger body 400s and never starts a run", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const missingProjectName = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel" }),
  });
  assert.equal(missingProjectName.status, 400);

  // "netlify"/"cloudflare-pages" are now real, supported targets (2026-08-15, all four Jini
  // targets) — a genuinely unrecognized target string is what this sub-case needs to exercise.
  const badTarget = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "aws-amplify", projectName: "demo" }),
  });
  assert.equal(badTarget.status, 400);

  const missingRepoForPages = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "octo", projectName: "demo" }),
  });
  assert.equal(missingRepoForPages.status, 400);

  // Valid shape, but an invalid VALUE (an owner containing a space) — this is
  // `validateStaticPublishConfig`'s job, exercised through the route, not re-implemented by it.
  const invalidOwnerValue = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "not valid!!", repo: "demo", projectName: "demo" }),
  });
  assert.equal(invalidOwnerValue.status, 400);

  const idle = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal((await idle.json()).status, "idle");
});

test("publish-site preview: netlify and cloudflare-pages are accepted targets (2026-08-15, all four Jini targets) — never 400 for a bare target with no other fields", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  for (const target of ["netlify", "cloudflare-pages"]) {
    const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=${target}`, { headers: { cookie } });
    assert.equal(res.status, 200, `${target} preview must not 400`);
    const body = await res.json();
    assert.equal(body.valid, true);
    assert.equal(body.basePath, null, `${target} must never carry a base path`);
    // No credential source is configured in this test's env — this proves the route ACCEPTS the
    // target and reports honestly, not that it fabricates a configured credential.
    assert.equal(body.credentialsConfigured, false);
  }
});

test("publish-site: trigger starts a real run (202), and — with no GITHUB_TOKEN configured — the poll settles quickly to an honest errored/NO_CREDENTIALS_CONFIGURED result, never touching a real GitHub/Vercel API", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  t.after(() => rmSync(publishOutputDir, { recursive: true, force: true }));

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", projectName: "demo" }),
  });
  assert.equal(trigger.status, 202);
  const triggerBody = await trigger.json();
  assert.equal(triggerBody.status, "running");
  assert.equal(triggerBody.target, "github-pages");
  assert.equal(triggerBody.finishedAtIso, null);

  let finalStatusBody: { status: string; [key: string]: unknown } = { status: "running" };
  for (let attempt = 0; attempt < 200 && finalStatusBody.status === "running"; attempt++) {
    await delay(20);
    const poll = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
    assert.equal(poll.status, 200);
    finalStatusBody = await poll.json();
  }

  assert.equal(finalStatusBody.status, "errored", `publish did not settle in time: ${JSON.stringify(finalStatusBody)}`);
  assert.ok(finalStatusBody.finishedAtIso, "a settled run must carry a finish timestamp");
  const result = finalStatusBody.result as { ok: boolean; code?: string; message?: string };
  assert.equal(result.ok, false);
  assert.equal(result.code, "NO_CREDENTIALS_CONFIGURED");
  assert.match(result.message ?? "", /GITHUB_TOKEN/);
  // The whole polled body, serialized, must never carry anything token-shaped — this run never had
  // a token to leak, and this assertion is the proof of that, not an assumption.
  assert.doesNotMatch(JSON.stringify(finalStatusBody), /Bearer |ghp_|["']token["']?\s*:\s*["'][^"']{4,}/i);
});

test("publish-site: a concurrent second trigger gets 409 while the first provider request is held open", async (t) => {
  // Its own dedicated temp dir (never this file's shared `publishOutputDir`), so a real export
  // triggered here can't collide on-disk with any other test's own real export — set directly on
  // `deps.publishOutputRootDir` below (via `testRouteDeps(runOutputDir)`), never through
  // `process.env.TOVU_PUBLISH_DIR` (adapter.ts no longer reads env vars at all — the OLD version of
  // this test mutated that env var mid-test, which only worked because `publishOutputDir` used to
  // re-read `process.env` at call time deep inside `publishStaticSite`; now the value is resolved
  // once when `deps` is built, so it must be set BEFORE `createApp(deps)`, not after).
  const runOutputDir = mkdtempSync(path.join(tmpdir(), "tovu-publish-race-test-"));
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps(runOutputDir) };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const previousVercelToken = process.env.VERCEL_TOKEN;
  // A non-empty value is all `createEnvPublishCredentialSource` requires — Jini's own adapter never
  // validates a token's shape client-side, and this exact value never leaves this process (the only
  // fetch call that would ever send it, to api.vercel.com, is intercepted below and never dispatched
  // over a real socket).
  process.env.VERCEL_TOKEN = "fake-token-for-concurrency-test-only";

  // Intercepts ONLY calls to Vercel's real API host — every other fetch (this test's own calls to
  // `baseUrl`, and the real export's own real HTTP calls to its in-process `127.0.0.1` listener,
  // see `site-exporter.ts`) passes through to the real, original `fetch` unchanged. This is what
  // holds the provider response open until the competing caller has been refused, while the
  // real export and HTTP entry points still run. No provider request leaves this process.
  // 616fde462 uploads files concurrently before creating ONE deployment. Accept uploads and hold
  // creation, so the count measures publish runs rather than the files in a single run.
  const realFetch = globalThis.fetch;
  const barrier = providerBarrier();
  let vercelCallCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.vercel.com/")) {
      // 315c5ab12 resolves the project's verified public domain before exporting (absolute
      // canonical/sitemap URLs); answer it like adapter.plugin-targets.unit.test.ts does.
      if (new URL(url).pathname === "/v9/projects/demo/domains") return Response.json({ domains: [{ name: "demo.vercel.app", verified: true }] });
      if (new URL(url).pathname === "/v2/files") return new Response(null, { status: 200 });
      assert.equal(new URL(url).pathname, "/v13/deployments");
      vercelCallCount += 1;
      barrier.enter();
      await barrier.held;
      return new Response(JSON.stringify({ error: { message: "intercepted — no real Vercel call was made" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input as never, init);
  }) as typeof fetch;
  t.after(() => {
    barrier.release();
    globalThis.fetch = realFetch;
    restoreEnvVar("VERCEL_TOKEN", previousVercelToken);
    rmSync(runOutputDir, { recursive: true, force: true });
  });

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", projectName: "demo" }),
  });
  assert.equal(trigger.status, 202);
  const triggerBody = await trigger.json();
  assert.equal(triggerBody.status, "running");

  await barrier.waitUntilEntered();
  // The provider barrier advances progress beyond the trigger's exporting snapshot. A conflict
  // reports the current held job while preserving its original identity and unfinished state.
  const heldStatus = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal(heldStatus.status, 200);
  const heldSnapshot = await heldStatus.json();
  const { progress: startedProgress, ...startedRun } = triggerBody;
  const { progress: heldProgress, ...heldRun } = heldSnapshot;
  assert.deepEqual(heldRun, startedRun);
  assert.equal(startedProgress.phase, "exporting");
  assert.equal(heldProgress.phase, "creating");
  // The provider request cannot settle until after the competing trigger is refused.
  const second = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", projectName: "demo" }),
  });
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: "a publish is already running", run: heldSnapshot });
  assert.equal(vercelCallCount, 1, "the refused trigger must not create a second deployment");
  barrier.release();

  let finalStatusBody: { status: string; [key: string]: unknown } = { status: "running" };
  for (let attempt = 0; attempt < 200 && finalStatusBody.status === "running"; attempt++) {
    await delay(20);
    const poll = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
    finalStatusBody = await poll.json();
  }
  assert.equal(finalStatusBody.status, "errored", `publish did not settle in time: ${JSON.stringify(finalStatusBody)}`);
  const result = finalStatusBody.result as { ok: boolean; code?: string };
  assert.equal(result.ok, false);
  assert.equal(result.code, "PROVIDER_ERROR");
  assert.equal(vercelCallCount, 1, "exactly one publish reached the (intercepted) Vercel API — the second trigger was refused before ever getting there");
});

test("publish-site: a concurrent call through the ASSISTANT TOOL while the HTTP route's own publish is in flight is refused, not raced — the two callers share one guard (Terra audit finding #1, 2026-08-16)", async (t) => {
  // Before the fix, `deployment_execute_static_publish` (`publish-agent-tools.ts`) called
  // `publishStaticSite` directly with nothing to check at all — this route's own `currentRun` slot
  // was private to this file, so a human triggering a publish via the admin UI and an agent's
  // confirmed `deployment_execute_static_publish` call in the SAME running server (the BYOK in-process
  // execution mode) could both start a real publish at once. This test drives BOTH entry points
  // against the SAME `deps` object a single server process would actually share, and proves the
  // second one — regardless of which caller goes second — is refused before it ever reaches a real
  // provider call, not merely delayed or silently raced.
  //
  // Its own dedicated temp dir (never this file's shared `publishOutputDir`), set directly on
  // `deps.publishOutputRootDir` via `testRouteDeps(runOutputDir)` — see the sibling "concurrent
  // second trigger" test above for why this can no longer be a mid-test `process.env.TOVU_PUBLISH_DIR`
  // mutation (adapter.ts no longer reads env vars at all; the value is resolved once when `deps` is
  // built, so it must be set BEFORE `createApp(deps)`).
  const runOutputDir = mkdtempSync(path.join(tmpdir(), "tovu-publish-cross-path-test-"));
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps(runOutputDir) };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const previousVercelToken = process.env.VERCEL_TOKEN;
  process.env.VERCEL_TOKEN = "fake-token-for-cross-path-test-only";

  // Same interception technique as the sibling "concurrent second trigger" test above — only calls to
  // Vercel's real API host are faked; the real export's own real in-process HTTP calls pass through.
  // Uploads succeed; the barrier and count apply to deployment creation, never individual files.
  const realFetch = globalThis.fetch;
  const barrier = providerBarrier();
  let vercelCallCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.vercel.com/")) {
      // 315c5ab12 resolves the project's verified public domain before exporting (absolute
      // canonical/sitemap URLs); answer it like adapter.plugin-targets.unit.test.ts does.
      if (new URL(url).pathname === "/v9/projects/demo/domains") return Response.json({ domains: [{ name: "demo.vercel.app", verified: true }] });
      if (new URL(url).pathname === "/v2/files") return new Response(null, { status: 200 });
      assert.equal(new URL(url).pathname, "/v13/deployments");
      vercelCallCount += 1;
      barrier.enter();
      await barrier.held;
      return new Response(JSON.stringify({ error: { message: "intercepted — no real Vercel call was made" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input as never, init);
  }) as typeof fetch;
  t.after(() => {
    barrier.release();
    globalThis.fetch = realFetch;
    restoreEnvVar("VERCEL_TOKEN", previousVercelToken);
    rmSync(runOutputDir, { recursive: true, force: true });
  });

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", projectName: "demo" }),
  });
  assert.equal(trigger.status, 202);
  assert.equal((await trigger.json()).status, "running");

  // Fired immediately, no delay — the HTTP route's own real export against the hermetic fixture is
  // still mid-flight (same real-export-duration race window the sibling test above relies on). Drives
  // the assistant tool's registrations directly against `toolDeps` — a spread of the SAME `deps`
  // object the app above is using, with only `authorize` and `siteConsent` overridden (this test is about the shared
  // run-slot guard, not permission wiring, which `publish-agent-tools.unit.test.ts` already certifies
  // on its own). `getPublishRunSnapshot`/`startPublishRun`/`runPublishAndAwait` all read/write ONE
  // module-scope slot in `static-publish/publish-run.ts` regardless of which `deps` object a caller
  // passes in, so this still exercises the real shared state a single server process would have.
  await barrier.waitUntilEntered();

  // why: the consent preflight (added with the consent tools) authorizes through its own port bound
  // to the real store, so the permission-wiring bypass above has to cover it too; consent itself is
  // certified by the consent-refusal tests below and in `publish-agent-tools.unit.test.ts`.
  const toolDeps = { ...deps, authorize: async () => ({ allowed: true, reason: "matched" }), siteConsent: { deploymentCheck: async () => null } };
  const exchangeId = "cross-path-publish-approval";
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => exchangeId }, defaultChannel: "mcp-ui" });
  const registrations = new Map(buildStaticPublishRegistrations(toolDeps, { surfaceExchanges }).map((r) => [r.descriptor.id, r]));
  const executeTool = registrations.get("deployment_execute_static_publish");
  assert.ok(executeTool, "expected 'deployment_execute_static_publish' to be wired");

  // Approve the current publish plan; the shared run guard must still refuse its second publish.
  const emitted: unknown[] = [];
  const pending = executeTool.handler({
    executionId: "exec-cross-path",
    principal: { id: "principal-cross-path" },
    run: { id: "run-cross-path" },
    input: { target: "vercel", projectName: "demo-from-tool" },
    signal: new AbortController().signal,
  }, {
    emitSurface: async (surface) => {
      emitted.push(surface);
      assert.match(JSON.stringify(surface), /Publish static site/);
      assert.match(JSON.stringify(surface), /demo-from-tool/);
      assert.deepEqual(surfaceExchanges.deliver({ exchangeId, principalId: "principal-cross-path", params: { decision: "confirm" } },
        { toolId: "deployment_execute_static_publish" }), { ok: true });
    },
  });
  // 6eac86229 formerly removed this card; the current publish-plan contract requires approval.
  // After that approval, a call racing the HTTP run still refuses with ALREADY_RUNNING before
  // another export or provider call, and sends no publication outcome card.
  const result = (await pending) as { published: boolean; cancelled: boolean; code?: string; message?: string };
  assert.equal(result.published, false);
  assert.equal(result.cancelled, false);
  assert.equal(
    result.code,
    "ALREADY_RUNNING",
    `expected the tool call to be refused while the HTTP route's own publish was still in flight, got: ${JSON.stringify(result)}`
  );
  assert.equal(emitted.length, 1, "only the approval card is emitted; a refused publish sends no outcome card");
  assert.equal(surfaceExchanges.size(), 0, "the answered approval leaves no exchange waiting");
  assert.equal(vercelCallCount, 1, "the refused assistant call must not create a second deployment");
  barrier.release();

  let finalStatusBody: { status: string; [key: string]: unknown } = { status: "running" };
  for (let attempt = 0; attempt < 200 && finalStatusBody.status === "running"; attempt++) {
    await delay(20);
    const poll = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
    finalStatusBody = await poll.json();
  }
  assert.equal(finalStatusBody.status, "errored", `HTTP route's own publish did not settle in time: ${JSON.stringify(finalStatusBody)}`);
  assert.equal(vercelCallCount, 1, "exactly one publish (the HTTP route's own) reached the intercepted Vercel API — the tool's own call never got there");
});

/**
 * `GET .../system/publish/preview` — the admin UI's read-only counterpart to
 * `deployment_preview_static_publish` (see `publish-site.ts`'s header). Same auth/workspace-404
 * shape as every other route in this file; the behavior worth pinning here is specific to a preview:
 * it never starts a run (no `currentRun` mutation, unlike every test above), the base path is
 * derived exactly as `computeBasePath` documents, and a resolved credential's boolean crosses the
 * response while the token string itself never does — proven the same way the earlier
 * NO_CREDENTIALS_CONFIGURED test proves it for the trigger route.
 */
test("publish-site preview: an unauthorized principal (no grants) gets 403", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl } = await bootAuthenticated(app, t);
  const cookie = await loginAsBarePrincipal(deps, baseUrl);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=vercel`, { headers: { cookie } });
  assert.equal(res.status, 403);
});

test("publish-site preview: a mismatched workspaceId 404s", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-the-real-workspace/${PUBLISH_PATH}/preview?target=vercel`, { headers: { cookie } });
  assert.equal(res.status, 404);
});

test("publish-site preview: a missing/unrecognized target, and a github-pages preview missing repo, both 400", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const noTarget = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview`, { headers: { cookie } });
  assert.equal(noTarget.status, 400);

  // Same "netlify is now a real target" note as the trigger route's own equivalent case above.
  const badTarget = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=aws-amplify`, { headers: { cookie } });
  assert.equal(badTarget.status, 400);

  const missingRepo = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages&owner=octo`, { headers: { cookie } });
  assert.equal(missingRepo.status, 400);
});

test("publish-site preview: github-pages reports the derived base path and, with no GITHUB_TOKEN configured, credentialsConfigured false — never starting a run", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  // Captured rather than asserted as a literal "idle": by this point in the file, the earlier
  // "trigger starts a real run" test (above) has already flipped the shared `currentRun` slot to
  // "errored" and nothing resets it — same shared-mutable-state discipline this file's own header
  // documents. What this test actually needs to prove is that a preview never MUTATES that slot,
  // whatever its value; asserting a specific status here would just be re-asserting another test's
  // leftover state.
  const before = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  const beforeBody = await before.json();

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages&owner=octo&repo=demo-repo`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    target: "github-pages",
    valid: true,
    validationError: null,
    basePath: "/demo-repo",
    credentialsConfigured: false,
    // github-pages now has THREE aliases (`GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_ACCESS_TOKEN` —
    // commit 5b035a93), so `readToken`'s reason message uses its multi-alias "none of ..." form,
    // not the single-name form this assertion asserted back when github-pages had only one alias.
    credentialGuidance:
      "none of GITHUB_TOKEN, GH_TOKEN, GITHUB_ACCESS_TOKEN is set — publishing to github-pages requires a token with write access configured in the server environment (any one of these env vars)",
  });

  // Never mutates `currentRun` — a preview is a pure read, so the run slot this file's other tests
  // share is untouched by calling it.
  const after = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.deepEqual(await after.json(), beforeBody);
});

test("publish-site preview: an invalid owner is reported as invalid with no base path, and vercel never carries one", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const invalidOwner = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages&owner=not%20valid!!&repo=demo`, { headers: { cookie } });
  assert.equal(invalidOwner.status, 200);
  const invalidBody = await invalidOwner.json();
  assert.equal(invalidBody.valid, false);
  assert.ok(invalidBody.validationError, "an invalid owner must report why");
  assert.equal(invalidBody.basePath, null);

  const vercel = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=vercel`, { headers: { cookie } });
  assert.equal(vercel.status, 200);
  const vercelBody = await vercel.json();
  assert.equal(vercelBody.valid, true);
  assert.equal(vercelBody.basePath, null);
  assert.equal("willInjectNojekyll" in vercelBody, false, "the .nojekyll marker is the github-pages module's business, not the preview's");
});

test("publish-site preview: with a token configured, credentialsConfigured is true and the token itself never crosses the response", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "ghp_fake-token-for-preview-test-only";
  t.after(() => {
    restoreEnvVar("GITHUB_TOKEN", previousToken);
  });

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages&owner=octo&repo=demo-repo`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.credentialsConfigured, true);
  assert.equal(body.credentialGuidance, null);
  assert.doesNotMatch(JSON.stringify(body), /ghp_fake-token-for-preview-test-only/, "the resolved token must never appear in a preview response");
});

/**
 * The tests below close out `check:route-coverage-diff`'s remaining unit-branch gaps in
 * `publish-site.ts`, on top of the extensive behavioral coverage already above:
 *
 * - The four target-specific parse branches (`parsePublishRequestBody`/`parsePreviewQuery`, now the
 *   `TRIGGER_TARGET_PARSERS`/`PREVIEW_TARGET_PARSERS` lookup tables) that the tests above never
 *   individually reached: an array-shaped trigger body, a missing owner / invalid branch / invalid
 *   teamId on the TRIGGER route specifically (the preview route's equivalents are covered above, but
 *   trigger and preview are two separate parse functions), and a netlify/cloudflare-pages TRIGGER
 *   (only their preview counterparts were exercised above), plus a valid branch/teamId value on both
 *   routes.
 * - All three routes' generic `catch` blocks (never reached above — every existing test's failure
 *   path is a domain 400/403/404/409, not an unexpected thrown error).
 * - All three routes' `req.params.workspaceId ?? ""` fallback, which — like every other route in
 *   this codebase (see `admin/seo/__tests__/put-entry.test.ts`'s own equivalent test) — Express's
 *   routing guarantees can never actually be `undefined` for a matched `:workspaceId` segment
 *   through any real HTTP request, so it's reached the same way: a direct handler invocation.
 */

test("publish-site: an array-shaped trigger body 400s (the same 'must be a JSON object' rejection as a non-object body)", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(["not", "an", "object"]),
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "request body must be a JSON object" });
});

test("publish-site: a trigger body missing 'owner' for github-pages, and an invalid (non-string) 'branch'/'teamId', all 400 -- the TRIGGER route's own copy of the shape checks the preview route already exercises above", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const missingOwner = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", repo: "demo-repo", projectName: "demo" }),
  });
  assert.equal(missingOwner.status, 400);
  assert.equal((await missingOwner.json()).error, "'owner' (non-empty string) is required for target 'github-pages'");

  const invalidBranch = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", branch: 42, projectName: "demo" }),
  });
  assert.equal(invalidBranch.status, 400);
  assert.equal((await invalidBranch.json()).error, "'branch' must be a string");

  const invalidTeamId = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", teamId: 42, projectName: "demo" }),
  });
  assert.equal(invalidTeamId.status, 400);
  assert.equal((await invalidTeamId.json()).error, "'teamId' must be a string");

  // `target` entirely absent (not just an unrecognized string, which `badTarget` above already
  // covers) -- `typeof raw.target === "string"` is false here, the other arm of that ternary.
  const missingTarget = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ projectName: "demo" }),
  });
  assert.equal(missingTarget.status, 400);
  assert.equal((await missingTarget.json()).error, "'target' (non-empty string) is required");
});

test("publish-site: a github-pages trigger WITH a valid 'branch', and a vercel trigger WITH a valid 'teamId', both parse and start a real run (202) -- same hermetic NO_CREDENTIALS_CONFIGURED settle as every other trigger test in this file", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const branchTrigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", branch: "gh-pages", projectName: "demo" }),
  });
  assert.equal(branchTrigger.status, 202);
  assert.equal((await branchTrigger.json()).target, "github-pages");

  let afterBranch: { status: string; result?: { code?: string } } = { status: "running" };
  for (let attempt = 0; attempt < 200 && afterBranch.status === "running"; attempt++) {
    await delay(20);
    afterBranch = await (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } })).json();
  }
  assert.equal(afterBranch.status, "errored", `branch trigger did not settle in time: ${JSON.stringify(afterBranch)}`);
  assert.equal(afterBranch.result?.code, "NO_CREDENTIALS_CONFIGURED");

  const teamIdTrigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", teamId: "team-123", projectName: "demo" }),
  });
  assert.equal(teamIdTrigger.status, 202);
  assert.equal((await teamIdTrigger.json()).target, "vercel");

  let afterTeamId: { status: string; result?: { code?: string } } = { status: "running" };
  for (let attempt = 0; attempt < 200 && afterTeamId.status === "running"; attempt++) {
    await delay(20);
    afterTeamId = await (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } })).json();
  }
  assert.equal(afterTeamId.status, "errored", `teamId trigger did not settle in time: ${JSON.stringify(afterTeamId)}`);
  assert.equal(afterTeamId.result?.code, "NO_CREDENTIALS_CONFIGURED");
});

test("publish-site: branch, teamId and projectName reach the provider port and a successful run completes", async (t) => {
  const deps = testRouteDeps();
  const originalLoad = deps.loadDeployTargets;
  const calls: Array<{ target: string; config: DeployTargetCreateContext["config"]; projectName: string }> = [];
  deps.loadDeployTargets = async ({ workspaceId }) => {
    const registry = await originalLoad({ workspaceId });
    const targets = registry.list().map((target): LoadedDeployTarget => ({
      ...target,
      module: {
        ...target.module,
        create(context) {
          return {
            id: target.descriptor.id,
            async publish(input: HostDeployPublishInput) {
              calls.push({ target: target.descriptor.id, config: { ...context.config }, projectName: input.projectName });
              return { targetId: target.descriptor.id, url: "https://published.example.test", status: "ready" };
            },
            async checkReachability() { return { reachable: true }; },
          };
        },
      },
    }));
    return { get: (id) => targets.find((target) => target.descriptor.id === id), list: () => targets, refusals: registry.refusals };
  };
  const previousGithub = process.env.GITHUB_TOKEN;
  const previousVercel = process.env.VERCEL_TOKEN;
  t.after(() => {
    restoreEnvVar("GITHUB_TOKEN", previousGithub);
    restoreEnvVar("VERCEL_TOKEN", previousVercel);
  });
  process.env.GITHUB_TOKEN = "fake-github-route-config";
  process.env.VERCEL_TOKEN = "fake-vercel-route-config";
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const inputs = [
    { target: "github-pages", owner: "octo", repo: "demo-repo", branch: "release-pages", projectName: "Branch Project" },
    { target: "vercel", teamId: "team-route-456", projectName: "Team Project" },
  ];
  for (const input of inputs) {
    const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(input),
    });
    assert.equal(trigger.status, 202);
    let after: { status: string; result?: { ok: boolean; url?: string } } = { status: "running" };
    for (let attempt = 0; attempt < 200 && after.status === "running"; attempt++) {
      await delay(20);
      after = await (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } })).json();
    }
    assert.equal(after.status, "completed", JSON.stringify(after));
    assert.equal(after.result?.ok, true);
    assert.equal(after.result?.url, "https://published.example.test");
  }
  assert.deepEqual(calls, [
    { target: "github-pages", config: { target: "github-pages", owner: "octo", repo: "demo-repo", branch: "release-pages" }, projectName: "Branch Project" },
    { target: "vercel", config: { target: "vercel", teamId: "team-route-456" }, projectName: "Team Project" },
  ]);
});

test("publish-site: the admin publish result names broken links and forms that nothing will receive", async (t) => {
  const deps = testRouteDeps();
  const originalLoad = deps.loadDeployTargets;
  deps.loadDeployTargets = async ({ workspaceId }) => {
    const registry = await originalLoad({ workspaceId });
    const targets = registry.list().map((target): LoadedDeployTarget => ({
      ...target,
      module: {
        ...target.module,
        create() {
          return {
            id: target.descriptor.id,
            async publish() { return { targetId: target.descriptor.id, url: "https://published.example.test", status: "ready" }; },
            async checkReachability() { return { reachable: true }; },
          };
        },
      },
    }));
    return { get: (id) => targets.find((target) => target.descriptor.id === id), list: () => targets, refusals: registry.refusals };
  };
  deps.formDestination = undefined;
  deps.exportSiteBound = async ({ outputDir }) => ({
    outputDir,
    routes: { succeeded: [{ path: "/contact", kind: "page", outputFile: "contact/index.html", data: '<form method="post" action="/forms/contact/submit"></form>' }], failed: [] },
    assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [],
    droppedReferences: [
      { page: "/", url: "/signin", attribute: "href", reason: "not-exported" },
      { page: "/contact", url: "/forms/contact/submit", attribute: "action", reason: "needs-server" },
    ],
  });
  const previousVercel = process.env.VERCEL_TOKEN;
  t.after(() => restoreEnvVar("VERCEL_TOKEN", previousVercel));
  process.env.VERCEL_TOKEN = "fake-vercel-route-warnings";
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const url = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`;

  const trigger = await fetch(url, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ target: "vercel", projectName: "Warnings Project" }) });
  assert.equal(trigger.status, 202);
  let after: { status: string; result?: { consentWarning?: string; formsWarning?: { forms: string[]; pages: string[] } } } = { status: "running" };
  for (let attempt = 0; attempt < 200 && after.status === "running"; attempt++) {
    await delay(20);
    after = await (await fetch(url, { headers: { cookie } })).json();
  }

  assert.equal(after.status, "completed", JSON.stringify(after));
  assert.equal(after.result?.consentWarning, "These links will not work on the published static site: /signin (on /).");
  assert.deepEqual(after.result?.formsWarning?.forms, ["contact"]);
  assert.deepEqual(after.result?.formsWarning?.pages, ["contact/index.html"]);
});

test("publish-site: netlify, cloudflare-pages and s3-compatible TRIGGER requests (not just their preview counterparts above) parse and start a real run (202)", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  // s3-compatible was refused here until T7b: the route now accepts any target the registry knows.
  for (const target of ["netlify", "cloudflare-pages", "s3-compatible"]) {
    const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ target, projectName: "demo" }),
    });
    assert.equal(trigger.status, 202, `${target} trigger must not 400`);
    assert.equal((await trigger.json()).target, target);

    let after: { status: string; result?: { code?: string } } = { status: "running" };
    for (let attempt = 0; attempt < 200 && after.status === "running"; attempt++) {
      await delay(20);
      after = await (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } })).json();
    }
    assert.equal(after.status, "errored", `${target} trigger did not settle in time: ${JSON.stringify(after)}`);
    assert.equal(after.result?.code, "NO_CREDENTIALS_CONFIGURED", target);
  }
});

test("publish-site preview: a missing owner entirely (not just blank) for github-pages 400s the same as a blank one", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages`, { headers: { cookie } });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "'owner' (non-empty string) is required for target 'github-pages'");
});

test("publish-site preview: a github-pages preview WITH a 'branch' query param, and a vercel preview WITH a 'teamId' query param, both still 200 -- proving the parse succeeds even though neither value is itself echoed in the response (basePath is owner/repo-derived only, per computeBasePath)", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const withBranch = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=github-pages&owner=octo&repo=demo-repo&branch=gh-pages`, { headers: { cookie } });
  assert.equal(withBranch.status, 200);
  const withBranchBody = await withBranch.json();
  assert.equal(withBranchBody.valid, true);
  assert.equal(withBranchBody.basePath, "/demo-repo");

  const withTeamId = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=vercel&teamId=team-123`, { headers: { cookie } });
  assert.equal(withTeamId.status, 200);
  const withTeamIdBody = await withTeamId.json();
  assert.equal(withTeamIdBody.valid, true);
  assert.equal(withTeamIdBody.basePath, null);
});

test("publish-site: an authorize() failure surfaces as a 500 on all three routes (trigger, status poll, preview) -- the one awaited call every route's own try wraps before any target-specific logic", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps(), authorize: async () => { throw new Error("boom"); } };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "vercel", projectName: "demo" }),
  });
  assert.equal(trigger.status, 500);
  assertAdminResponse({ actual: await trigger.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The system setting publishing could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "system setting publishing" } });

  const status = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  assert.equal(status.status, 500);
  assertAdminResponse({ actual: await status.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The system information could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load system information" } });

  const preview = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}/preview?target=vercel`, { headers: { cookie } });
  assert.equal(preview.status, 500);
  assertAdminResponse({ actual: await preview.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The system information could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load system information" } });
});

test("publish-site: workspaceId can never actually be undefined through this app's real composition on any of the three routes (a matched `:param` segment is always a populated string) -- reached by calling each real handler directly, the same type-bypass technique put-entry.test.ts's own equivalent test uses", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);

  const triggerHandler = extractRouteHandler(app, "post", "/api/admin/v1/workspaces/:workspaceId/system/publish");
  {
    const { res, capture } = createCapturingResponse();
    const req = { params: { workspaceId: undefined }, body: { target: "vercel", projectName: "demo" } } as unknown as Parameters<
      typeof triggerHandler
    >[0];
    await triggerHandler(req, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
  }

  const statusHandler = extractRouteHandler(app, "get", "/api/admin/v1/workspaces/:workspaceId/system/publish");
  {
    const { res, capture } = createCapturingResponse();
    const req = { params: { workspaceId: undefined } } as unknown as Parameters<typeof statusHandler>[0];
    await statusHandler(req, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
  }

  const previewHandler = extractRouteHandler(app, "get", "/api/admin/v1/workspaces/:workspaceId/system/publish/preview");
  {
    const { res, capture } = createCapturingResponse();
    const req = { params: { workspaceId: undefined }, query: { target: "vercel" } } as unknown as Parameters<
      typeof previewHandler
    >[0];
    await previewHandler(req, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
  }
});

// --- credentialId: the trigger binds the publish to the connection the operator chose ------------
// terra review 2026-09-20, finding 1 (Critical). The trigger body carried no credential id, so the
// server published with whichever saved row was `is_default` when the POST landed — a publish fired
// inside a "make this one the default" window went to the PREVIOUS account. The body now carries the
// chosen connection's id, and an id this workspace does not own must REFUSE, never quietly fall back
// to the default row or to the server-environment-variable token.

test("publish-site: a trigger naming a credential this workspace does not own is refused by the run — never falls back to the default/env credential", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", projectName: "demo", credentialId: "cred-from-another-workspace" }),
  });
  assert.equal(trigger.status, 202);

  let finalStatusBody: { status: string; [key: string]: unknown } = { status: "running" };
  for (let attempt = 0; attempt < 200 && finalStatusBody.status === "running"; attempt++) {
    await delay(20);
    const poll = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
    assert.equal(poll.status, 200);
    finalStatusBody = await poll.json();
  }

  assert.equal(finalStatusBody.status, "errored", `publish did not settle in time: ${JSON.stringify(finalStatusBody)}`);
  const result = finalStatusBody.result as { ok: boolean; code?: string; message?: string };
  assert.equal(result.ok, false);
  assert.equal(result.code, "NO_CREDENTIALS_CONFIGURED");
  // Jini 0.7.5's publish adapter appends the agent's key-picker guidance to every missing-credential reason.
  assert.equal(
    result.message,
    "the selected publish credential is not available in this workspace — reload the Static Site tab and choose a connection again"
      + " If no key is saved for this site, call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites;"
      + " the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable."
      + " Never ask the person to create a token before showing the picker."
  );
  // The discriminating half: without the id threaded through, this run would have gone looking for
  // the provider's default and then the env var, and the message would name GITHUB_TOKEN instead.
  assert.doesNotMatch(result.message ?? "", /GITHUB_TOKEN/);
  assert.doesNotMatch(result.message ?? "", /cred-from-another-workspace/, "never echo caller-supplied input back into an error message");
});

test("publish-site: a non-string or blank 'credentialId' 400s and never starts a run", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  for (const credentialId of [42, "", "   ", null]) {
    const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", projectName: "demo", credentialId }),
    });
    assert.equal(res.status, 400, `credentialId ${JSON.stringify(credentialId)} must be rejected`);
    const body = await res.json();
    assert.equal(body.error, "'credentialId' must be a non-empty string when present");
  }

  const poll = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } });
  const snapshot = await poll.json();
  assert.notEqual(snapshot.status, "running", "a 400 must never have started a run");
});

/**
 * `GET .../system/publish-targets` — the registry's targets, for the admin UI to render its publish
 * card from descriptors instead of a hard-coded vendor list (deploy plan T7b/T7f). `system.read`,
 * like the preview.
 */
test("publish-targets: lists every registry target with its label and declared config fields", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish-targets`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { targets: { id: string; label: string; configFields: { name: string; label: string; required: boolean }[] }[] };
  const expected = (await deps.loadDeployTargets({ workspaceId: deps.workspaceId })).list();
  assert.deepEqual(
    body.targets.map((target) => target.id),
    expected.map((target) => target.descriptor.id),
  );
  const github = body.targets.find((target) => target.id === "github-pages");
  assert.ok(github, "the bundled plugin's github-pages target must be listed");
  assert.deepEqual(
    github.configFields.map((field) => [field.name, field.required]),
    [["owner", true], ["repo", true], ["branch", false]],
  );
  assert.equal(JSON.stringify(body).includes("module"), false, "a module path is server-internal and never crosses the response");
});

test("publish-targets: a target with a saved credential carries its form's field specs, secret flagged, no vendor id", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish-targets`, { headers: { cookie } });
  assert.equal(res.status, 200);
  type Field = { name: string; required: boolean; secret?: true };
  const body = (await res.json()) as { targets: { id: string; credential?: { help?: string; tokenField: string; fields: Field[] } }[] };
  const cloudflare = body.targets.find((target) => target.id === "cloudflare-pages");
  assert.ok(cloudflare?.credential, "cloudflare-pages declares a saved credential");
  assert.equal(cloudflare.credential.tokenField, "token");
  assert.deepEqual(
    cloudflare.credential.fields.map((field) => [field.name, field.required, field.secret === true]),
    // No credential `projectName`: the host module never read it, so 53c8fddec stopped declaring it.
    [["token", true, true], ["accountId", true, false], ["zoneId", false, false]],
  );
  const s3 = body.targets.find((target) => target.id === "s3-compatible");
  assert.equal(s3?.credential?.tokenField, "secretAccessKey");
  assert.equal(typeof s3?.credential?.help, "string");
  // The vendor's display name is for the form; only its id stays server-internal.
  assert.equal((cloudflare.credential as { vendorLabel?: string }).vendorLabel, "Cloudflare");
  assert.equal(JSON.stringify(body).includes("vendorId"), false, "a vendor id is server-internal");
});

test("publish-targets: a target's i18n block crosses the response exactly as its plugin declares it", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish-targets`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { targets: { id: string; i18n?: Record<string, Record<string, string>> }[] };
  const declared = (await deps.loadDeployTargets({ workspaceId: deps.workspaceId })).get("vercel")?.descriptor.i18n;
  assert.ok(declared?.es, "the bundled vercel target ships Spanish translations");
  assert.deepEqual(body.targets.find((target) => target.id === "vercel")?.i18n, declared);
});

test("publish-targets: an unauthorized principal gets 403 and a mismatched workspaceId 404s", async (t) => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const app = createApp(deps);
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const mismatched = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-the-real-workspace/system/publish-targets`, { headers: { cookie } });
  assert.equal(mismatched.status, 404);

  const bareCookie = await loginAsBarePrincipal(deps, baseUrl);
  const forbidden = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish-targets`, { headers: { cookie: bareCookie } });
  assert.equal(forbidden.status, 403);
});

test("publish destinations: empty array, saved public destination, system.read gate and workspace isolation", async t => {
  const historyStore = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  const deps = { ...testRouteDeps(), publishHistoryStore: historyStore };
  // Prove listing needs only system.read, while the existing trigger still needs system.publish.
  const permissions: string[] = [];
  const originalAuthorize = deps.authorize;
  deps.authorize = async input => { permissions.push(input.permission); return originalAuthorize(input); };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const url = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish/destinations`;
  const empty = await fetch(url, { headers: { cookie } });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);
  assert.deepEqual(permissions.slice(-2), ["system.read", "publish_content.read"]);
  const saved = {
    target: "vercel", projectName: "my-site", credentialId: "connection-a", url: "https://my-site.vercel.app",
    configFields: { teamId: "team-a", token: "SECRET", undeclared: "SECRET" },
    reachable: true, status: "ready", publishedAt: "2026-10-18T00:00:00Z", triggeredBy: "admin_ui" as const,
  };
  await historyStore.recordSuccess({ workspaceId: deps.workspaceId, entry: saved });
  await historyStore.recordSuccess({ workspaceId: "foreign", entry: { ...saved, projectName: "foreign" } });
  await historyStore.recordSuccess({ workspaceId: deps.workspaceId, entry: { ...saved, projectName: "partial", reachable: false } });
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{
    id: "static:vercel:my-site", kind: "static", label: "Vercel: my-site", url: saved.url,
    target: "vercel", projectName: "my-site", credentialId: "connection-a", configFields: { teamId: "team-a" },
    lastPublishedAt: saved.publishedAt,
  }]);
  assert.equal((await fetch(url.replace(deps.workspaceId, "foreign"), { headers: { cookie } })).status, 404);
  const bareCookie = await loginAsBarePrincipal(deps, baseUrl);
  assert.equal((await fetch(url, { headers: { cookie: bareCookie } })).status, 403);
});


test("publish destinations: peer rows and deploy links require publish_content.read; deleted peers disappear", async t => {
  const historyStore = new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit });
  const deps = { ...testRouteDeps(), publishHistoryStore: historyStore };
  let peerReadAllowed = true;
  const authorize = deps.authorize;
  deps.authorize = input => input.permission === "publish_content.read" && !peerReadAllowed
    ? Promise.resolve({ allowed: false, reason: "denied" }) : authorize(input);
  await deps.publishContentPeerRepo.insert({ record: { workspaceId: deps.workspaceId, id: "peer-saved", label: "Live",
    baseUrl: "https://live.example.test", remoteWorkspaceId: "remote", sealed: null, masked: null,
    aadVersion: 1, createdAt: "2026-10-18T00:00:00Z", updatedAt: "2026-10-18T00:00:00Z" } });
  const common = { url: "https://live.example.test/", reachable: true, status: "applied", publishedAt: "2026-10-18T03:00:00Z", triggeredBy: "admin_ui" as const };
  await historyStore.recordSuccess({ workspaceId: deps.workspaceId, entry: { ...common, kind: "tovu-peer", target: "peer-saved", projectName: "" } });
  await historyStore.recordSuccess({ workspaceId: deps.workspaceId, entry: { ...common, kind: "deploy", target: "custom-server", projectName: "Site", publishedAt: "2026-10-18T02:00:00Z" } });
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const url = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish/destinations`;
  const read = async () => { const res = await fetch(url, { headers: { cookie } }); assert.equal(res.status, 200); return await res.json(); };
  const connected = await read();
  assert.deepEqual(connected.map((row: any) => row.kind), ["tovu-peer", "deploy"]);
  assert.equal(connected[0].peerId, "peer-saved");
  assert.equal(connected[1].linkedPeerId, "peer-saved");
  assert.equal(JSON.stringify(connected).includes("sealed"), false);
  peerReadAllowed = false;
  const restricted = await read();
  assert.deepEqual(restricted.map((row: any) => row.kind), ["deploy"]);
  assert.equal("linkedPeerId" in restricted[0], false);
  peerReadAllowed = true;
  await deps.publishContentPeerRepo.delete({ workspaceId: deps.workspaceId, id: "peer-saved" });
  assert.deepEqual(await read(), restricted);
});

test('publish-site HTTP cannot substitute a request flag for exact human domain confirmation', async t => {
  const deps: ReturnType<typeof createRouteDeps> = { ...testRouteDeps() };
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'cloudflare-workers', projectName: 'demo', customDomain: 'example.com', confirmed: true }),
  });
  assert.equal(response.status, 409);
  const body = await response.json() as { code: string; error: string };
  assert.equal(body.code, 'DOMAIN_CONFIRMATION_REQUIRED');
  assert.match(body.error, /exact domain changes.*chat/);
});


test("publish-site: enabled consent returns 409 with explicit choices before starting a deployment", async t => {
  const deps = testRouteDeps();
  assert.ok(deps.siteConsent);
  deps.siteConsent.deploymentCheck = async () => ({ code: 'CONSENT_REVIEW_REQUIRED', error: 'Review cookie consent', blockingProblems: [], choices: [{ id: 'fix-now', label: 'Fix now', href: '/consent', action: 'Review' }, { id: 'publish-without-banner', label: 'Publish without banner', href: '/consent', action: 'Publish an explicitly disabled policy' }] });
  deps.exportSiteBound = async () => assert.fail('no export before consent choice');
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ target: 'github-pages', owner: 'octo', repo: 'demo-repo', projectName: 'demo' }) });
  assert.equal(response.status, 409);
  const body = await response.json(); assert.equal(body.code, 'CONSENT_REVIEW_REQUIRED');
  assert.deepEqual(body.choices.map((choice: { id: string }) => choice.id), ['fix-now', 'publish-without-banner']);
});

test("publish-site: consent never blocks a static publish, whether the banner is default-off or the owner turned it on", async t => {
  // Real consent preflight (no stub). Since Jini 0.7.47 consent problems are warnings, not refusals.
  const deps = testRouteDeps();
  assert.ok(deps.siteConsent);
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  t.after(() => rmSync(publishOutputDir, { recursive: true, force: true }));
  const publishOnce = async () => {
    const trigger = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ target: "github-pages", owner: "octo", repo: "demo-repo", projectName: "demo" }) });
    assert.equal(trigger.status, 202, JSON.stringify(await trigger.clone().json()));
    for (let attempt = 0, status = "running"; attempt < 200 && status === "running"; attempt++) {
      await delay(20);
      status = (await (await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/${PUBLISH_PATH}`, { headers: { cookie } })).json()).status;
    }
  };
  await publishOnce();
  const principalId = await deps.ownerPrincipalId;
  await setSetting({ deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, principals: deps.principalRepo, authorize: deps.authorize },
    input: { namespace: SITE_CONSENT_NAMESPACE, key: "enabled", value: true, scope: "workspace", workspaceId: deps.workspaceId, callerPrincipalId: principalId } });
  assert.equal(await deps.siteConsent.deploymentCheck({ principalId, permission: "system.publish" }), null);
  assert.deepEqual(await deps.siteConsent.deploymentWarnings({ principalId, permission: "system.publish" }),
    [{ code: "PRIVACY_PAGE_MISSING", field: "privacyPolicyUrl", message: "Publish the linked privacy page before enabling consent." }]);
  // The publish still starts with that warning outstanding.
  await publishOnce();
});


test("auth denial writes once and records one blocked event, and a granted destination read still omits peers without peer capability", async t => {
  const deps = { ...testRouteDeps(), publishHistoryStore: new InMemoryPublishHistoryStore({ peerKind: "tovu-peer", resolvePublishHistoryListLimit }) };
  const order: string[] = [];
  const permissions: string[] = [];
  deps.authorize = async input => { permissions.push(input.permission); return { allowed: input.permission === "system.read", reason: "fixture" }; };
  deps.tracker = { ...deps.tracker, capture: async (event, options) => {
    if (event.name === "site_publish_blocked") order.push(`blocked:${options?.properties?.reasonClass}`);
  } };
  deps.publishContentPeerRepo.listByWorkspace = async () => assert.fail("peer rows need their own capability");
  const app = express(); app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.principal = { id: "owner" };
    const json = res.json.bind(res);
    res.json = body => { order.push("write"); return json(body); };
    next();
  });
  const context = createPublishSiteContext({ deps });
  registerAdminPublishTriggerRoute({ errors: createRouteIncidentReporter().errors, app, context }); registerAdminPublishDestinationsRoute({ errors: createRouteIncidentReporter().errors, app, context });
  const base = await startTestServer(app, t), root = `${base}/api/admin/v1/workspaces/${deps.workspaceId}/system/publish`;
  const denied = await fetch(root, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(denied.status, 403);
  assert.deepEqual(order, ["write", "blocked:auth"]);
  order.length = 0;
  const foreign = await fetch(root.replace(deps.workspaceId, "foreign"), { method: "POST" });
  assert.equal(foreign.status, 404); assert.deepEqual(order, ["write"]);
  const destinations = await fetch(root + "/destinations");
  assert.equal(destinations.status, 200); assert.deepEqual(await destinations.json(), []);
  assert.deepEqual(permissions, ["system.publish", "system.read", "publish_content.read"]);
});
