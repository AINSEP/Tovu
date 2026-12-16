import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createRouteDeps } from "../../../runtime/composition/app.js";
import { registerSignInHandoffRoutes } from "../sign-in-handoff.js";
import { SIGN_IN_HANDOFF_SESSION_TTL_MS } from "../sign-in-handoff-store.js";
import { draftPreviewPath, resolveDraftPreviewPath } from "../draft-preview-path.js";

/**
 * @file The draft preview path behind `web_screenshot_page`'s `entryId`: one entry's admin template
 * preview, reached through the same one-use, path-scoped handoff the desktop uses for sign-in.
 */

/** A composed in-memory site with one entry that has an explicit template choice. */
async function entryFixture({ barePage = false } = {}) {
  const deps = createRouteDeps();
  await deps.identityReady;
  const entry = (await deps.postRepo.list({ workspaceId: deps.workspaceId }))[0];
  assert.ok(entry, "precondition: the composed site has an entry");
  if (barePage) {
    await deps.postRepo.save({ ...entry, status: "draft", kind: "page", templateChoice: "", bodyFormat: "html", bodyHtml: "<p>Only in this draft</p>" });
  } else {
    await deps.postRepo.save({ ...entry, status: "draft", templateChoice: "article.html" });
  }
  return { deps, entryId: entry.id };
}

test("a draft entry resolves to a handoff for its own admin preview", async () => {
  const { deps, entryId } = await entryFixture();
  const minted: { siteBinding: object; workspaceId: string; principalId: string; path: string }[] = [];
  const path = await resolveDraftPreviewPath({ deps, principalId: await deps.ownerPrincipalId, entryId, mint: (input) => { minted.push(input); return "token-1"; } });
  assert.equal(path, "/api/sign-in-handoff/token-1");
  assert.deepEqual(minted, [{
    siteBinding: deps.siteBinding, workspaceId: deps.workspaceId,
    principalId: await deps.ownerPrincipalId,
    path: `/api/admin/v1/workspaces/${deps.workspaceId}/posts/${entryId}/template-preview?templateChoice=article.html`,
  }]);
});

test("a missing entry is refused by name and mints nothing", async () => {
  const deps = createRouteDeps();
  await deps.identityReady;
  let mints = 0;
  const failure = await resolveDraftPreviewPath({ deps, principalId: await deps.ownerPrincipalId, entryId: "no-such-entry", mint: () => { mints++; return "t"; } })
    .catch((error: unknown) => error);
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /no content entry 'no-such-entry'/);
  assert.equal(mints, 0);
});

test("the preview credential is one-use and scoped to that entry's preview path", async (t) => {
  const { deps, entryId } = await entryFixture();
  const url = await resolveDraftPreviewPath({ deps, principalId: await deps.ownerPrincipalId, entryId });
  const sessions: { principalId: string; path: string; ttlMs: number }[] = [];
  const app = express();
  registerSignInHandoffRoutes({ app, ports: {
    siteBinding: deps.siteBinding, workspaceId: deps.workspaceId,
    setPathScopedSession: async ({ principalId, path, ttlMs }) => { sessions.push({ principalId, path, ttlMs }); },
  } });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const open = () => fetch(root + url, { redirect: "manual" });

  const first = await open();
  const previewPath = draftPreviewPath({ workspaceId: deps.workspaceId, entryId, templateChoice: "article.html" });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get("location"), previewPath);
  assert.deepEqual(sessions, [{ principalId: await deps.ownerPrincipalId, path: previewPath, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS }]);
  assert.equal((await open()).status, 400, "a second open must be refused");
  assert.equal(sessions.length, 1);
});

test("the real capture app redeems the handoff and serves the gated draft preview once signed in", async t => {
  const { deps, entryId } = await entryFixture({ barePage: true });
  const principalId = await deps.ownerPrincipalId;
  const handoff = await resolveDraftPreviewPath({ deps, principalId, entryId });
  const root = await startTestServer(deps.createSiteApp({ consentAudit: true }), t);
  const open = () => fetch(root + handoff, { redirect: "manual" });
  const response = await open();
  assert.equal(response.status, 302);
  const path = draftPreviewPath({ workspaceId: deps.workspaceId, entryId, templateChoice: "" });
  assert.equal(response.headers.get("location"), path);
  const session = response.headers.get("set-cookie");
  assert.ok(session?.includes(`Path=${path.split("?")[0]};`));
  assert.equal((await open()).status, 400);
  assert.equal((await fetch(root + path)).status, 401);
  const preview = await fetch(root + path, { headers: { cookie: session!.split(";")[0]! } });
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /Only in this draft/);
  assert.match(preview.headers.get("content-type") ?? "", /text\/html/);
});

test("a caller without content.read cannot mint a draft session as the owner", async () => {
  const { deps, entryId } = await entryFixture();
  let minted = false;
  const denied = { ...deps, authorize: async () => ({ allowed: false, reason: "denied" }) };
  await assert.rejects(resolveDraftPreviewPath({ deps: denied, principalId: "reader", entryId, mint: () => { minted = true; return "unexpected"; } }));
  assert.equal(minted, false);
});
