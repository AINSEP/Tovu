/**
 * @file Phase-C unit tests for the pure helpers of `agent-plugin-connections.ts`: which runtime
 * the API connections sign in as (desktop only under Electron's own Node) and which origin the
 * hosted callback is built on (an operator `TOVU_PUBLIC_URL` that is a real http(s) URL wins; a
 * malformed or non-http(s) one counts as unset; an empty derived origin is none).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { apiConnectionPublicOrigin, resolveApiConnectionRuntime, sharedApiConnectionOptions } from "../agent-plugin-connections.js";
import type { ProjectStore } from "../project-store.js";
import { portFake } from "#src/server/__tests__/helpers/port-fake";

test("runtime: desktop only when the shell runs this server as Electron's own Node", () => {
  assert.equal(resolveApiConnectionRuntime({ env: { ELECTRON_RUN_AS_NODE: "1" } }), "desktop");
  assert.equal(resolveApiConnectionRuntime({ env: { ELECTRON_RUN_AS_NODE: "true" } }), "hosted");
  assert.equal(resolveApiConnectionRuntime({ env: {} }), "hosted");
});

test("public origin: an operator https or http TOVU_PUBLIC_URL wins over the derived origin, reduced to its origin", () => {
  assert.equal(apiConnectionPublicOrigin({ env: { TOVU_PUBLIC_URL: " https://site.example/admin?x=1 " }, derivedPublicOrigin: "http://127.0.0.1:4000" }), "https://site.example");
  assert.equal(apiConnectionPublicOrigin({ env: { TOVU_PUBLIC_URL: "http://intranet.test:8080" }, derivedPublicOrigin: "http://127.0.0.1:4000" }), "http://intranet.test:8080");
});

test("public origin: a malformed or non-http(s) TOVU_PUBLIC_URL counts as unset", () => {
  for (const configured of ["not a url", "ftp://files.example", "javascript:alert(1)", "   "]) {
    assert.equal(apiConnectionPublicOrigin({ env: { TOVU_PUBLIC_URL: configured }, derivedPublicOrigin: "http://127.0.0.1:4000" }), "http://127.0.0.1:4000", configured);
  }
});

test("public origin: with nothing configured and no (or an empty) derived origin there is none", () => {
  assert.equal(apiConnectionPublicOrigin({ env: {}, derivedPublicOrigin: undefined }), undefined);
  assert.equal(apiConnectionPublicOrigin({ env: {}, derivedPublicOrigin: "" }), undefined);
});

test("shared connections require both an owner store and a site UUID and reuse the owner's ports", () => {
  const site = { siteId: "site-uuid", siteName: "Site A", ownerPrincipalId: Promise.resolve("owner-a"),
    bindings: { read: async () => null, set: async () => assert.fail("composition must not write bindings"),
      remove: async () => assert.fail("composition must not remove bindings") } };
  const projectStore = portFake<ProjectStore>({
    vault: portFake<ProjectStore["vault"]>({ workspaceId: "project" }),
    attachments: portFake<ProjectStore["attachments"]>({}),
    transaction: async ({ run }) => run(),
  });
  assert.equal(sharedApiConnectionOptions({ ...site, projectStore: undefined }), undefined);
  assert.equal(sharedApiConnectionOptions({ ...site, siteId: "", projectStore }), undefined);
  const shared = sharedApiConnectionOptions({ ...site, projectStore });
  assert.deepEqual(shared, { ...site, scope: projectStore.vault, attachments: projectStore.attachments, transaction: projectStore.transaction });
  assert.equal(shared?.bindings, site.bindings);
  assert.equal(shared?.scope, projectStore.vault);
  assert.equal(shared?.attachments, projectStore.attachments);
  assert.equal(shared?.transaction, projectStore.transaction);
});
