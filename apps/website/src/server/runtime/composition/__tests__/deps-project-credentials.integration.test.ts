import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createCustomCredential, resolveCustomCredentialByLabel } from "#src/features/custom-credentials/index";
import { createPublishCredential, resolveDefaultForPublish } from "#src/features/deployments/publish-credentials/store";
import { loadBundledDeployTargets } from "#src/features/deployments/deploy-targets/__tests__/bundled-deploy-targets.fixture";
import type { RouteDeps } from "#src/server/routes/types";
import { openProjectStore } from "#src/server/runtime/composition/project-store";
import { createSiteRouteDeps } from "#src/server/runtime/composition/deps";

/**
 * @file The real composition root (`deps.ts`) wires custom and publish credentials project-first
 * (owner 2026-10-25): a key saved from site A lands in the shared `project.db` and site B of the same
 * project reads it only after explicit attachment; an unavailable configured owner store refuses saves without site copies.
 */

function withSiteKey(t: TestContext, hex: string): void {
  const previous = process.env.TOVU_SITE_KEY;
  process.env.TOVU_SITE_KEY = hex;
  t.after(() => { if (previous === undefined) delete process.env.TOVU_SITE_KEY; else process.env.TOVU_SITE_KEY = previous; });
}

async function bootSite(required: { siteDir: string; openProjectStore: () => ReturnType<typeof openProjectStore> }): Promise<{ deps: RouteDeps; close: () => Promise<void> }> {
  fs.mkdirSync(required.siteDir, { recursive: true });
  fs.writeFileSync(path.join(required.siteDir, ".site-meta.json"), JSON.stringify({ siteId: `uuid-${path.basename(required.siteDir)}` }));
  let close = async () => {};
  const deps = await createSiteRouteDeps({}, { dbPath: path.join(required.siteDir, "content.db"), overrides: { openProjectStore: required.openProjectStore,
    siteBinding: { dir: required.siteDir, name: path.basename(required.siteDir), dirOverridden: true, switcherCompatible: false },
    onStoreOpened: ({ store }, _optional = {}) => { close = () => store.close(); } } });
  await deps.identityReady;
  return { deps, close: async () => { await deps.pluginRuntimeReady; await close(); } };
}

const saveKey = (deps: RouteDeps, token: string) => createCustomCredential({ repo: deps.customCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
  keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen },
{ workspaceId: deps.workspaceId, label: "hosting", category: "hosting", baseUrl: "https://api.example.test", connection: { token } });

test("a key saved from site A lands in project.db and site B cannot use it until attached", async (t) => {
  withSiteKey(t, "ab".repeat(32));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-project-credentials-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sitesHome = path.join(root, "Tovu");
  const projectStore = () => openProjectStore({ sitesHome, home: path.join(root, "home") });
  const token = `tok-${"s".repeat(14)}`;
  const a = await bootSite({ siteDir: path.join(sitesHome, "site-a"), openProjectStore: projectStore });
  let id: string;
  try {
    const saved = await saveKey(a.deps, token);
    assert.equal(saved.scope, "project"); id = saved.id;
    assert.equal(JSON.stringify(saved).includes(token), false);
    assert.equal(await resolveCustomCredentialByLabel({ repo: a.deps.customCredentialSetRepo, sealer: a.deps.siteAssistantSecretSealer }, { workspaceId: a.deps.workspaceId, label: "hosting" }), null);
    await assert.rejects(saveKey(a.deps, token), /Use a saved key/);
    await a.deps.projectKeys!.use({ keyId: id, use: true });
  } finally { await a.close(); }
  const b = await bootSite({ siteDir: path.join(sitesHome, "site-b"), openProjectStore: projectStore });
  try {
    const read = () => resolveCustomCredentialByLabel({ repo: b.deps.customCredentialSetRepo, sealer: b.deps.siteAssistantSecretSealer }, { workspaceId: b.deps.workspaceId, label: "hosting" });
    assert.equal(await read(), null);
    await b.deps.projectKeys!.use({ keyId: id!, use: true });
    const resolved = await resolveCustomCredentialByLabel({ repo: b.deps.customCredentialSetRepo, sealer: b.deps.siteAssistantSecretSealer }, { workspaceId: b.deps.workspaceId, label: "hosting" });
    assert.equal(resolved?.connection.token, token);
    await b.deps.projectKeys!.use({ keyId: id!, use: false });
    assert.equal(await read(), null);
  } finally { await b.close(); }
});

// The composed repo and keys; the bundled host fixture stands in for installed hosting plugins.
const publishDeps = (deps: RouteDeps) => ({ repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer,
  keyring: deps.siteAssistantSecretKeyring, clock: deps.clock, idGen: deps.idGen, loadDeployTargets: loadBundledDeployTargets });

test("a publish-host connection saved from site A deploys from site B only after attachment", async (t) => {
  withSiteKey(t, "ef".repeat(32));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-project-publish-credentials-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sitesHome = path.join(root, "Tovu");
  const projectStore = () => openProjectStore({ sitesHome, home: path.join(root, "home") });
  const token = `tok-${"p".repeat(14)}`;
  const a = await bootSite({ siteDir: path.join(sitesHome, "site-a"), openProjectStore: projectStore });
  let id: string;
  try {
    const saved = await createPublishCredential(publishDeps(a.deps), { workspaceId: a.deps.workspaceId, label: "default", connection: { providerId: "vercel", token } });
    assert.equal(saved.scope, "project");
    id = saved.id;
  } finally { await a.close(); }
  const b = await bootSite({ siteDir: path.join(sitesHome, "site-b"), openProjectStore: projectStore });
  try {
    assert.equal(await resolveDefaultForPublish(publishDeps(b.deps), { workspaceId: b.deps.workspaceId, providerId: "vercel" }), null);
    await b.deps.projectKeys!.use({ keyId: id!, use: true });
    const resolved = await resolveDefaultForPublish(publishDeps(b.deps), { workspaceId: b.deps.workspaceId, providerId: "vercel" });
    // Jini 0.7.43 returns the stored revision so a later rotate can compare-and-swap; a fresh save is revision 1.
    assert.deepEqual(resolved, { id, revision: 1, label: "default", connection: { providerId: "vercel", token } });
  } finally { await b.close(); }
});

test("an owner-store outage leaves local saves usable", async (t) => {
  withSiteKey(t, "cd".repeat(32));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-project-credentials-down-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const originalWarn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = originalWarn; });
  const site = await bootSite({ siteDir: path.join(root, "site"), openProjectStore: () => Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" })) });
  try {
    const token = `tok-${"d".repeat(14)}`;
    const saved = await saveKey(site.deps, token);
    assert.equal(saved.scope, undefined);
    assert.equal((await resolveCustomCredentialByLabel({ repo: site.deps.customCredentialSetRepo, sealer: site.deps.siteAssistantSecretSealer }, { workspaceId: site.deps.workspaceId, label: "hosting" }))?.connection.token, token);
  } finally { await site.close(); }
});


test("opening Shared Keys never moves, edits or grants an existing site's local key", async t => {
  withSiteKey(t, "89".repeat(32));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-local-keys-stay-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const siteDir = path.join(root, "sites", "existing");
  const local = await bootSite({ siteDir, openProjectStore: async () => undefined as never });
  const token = `tok-${"local".repeat(5)}`;
  let id: string, before: unknown;
  try {
    const saved = await saveKey(local.deps, token);
    id = saved.id;
    before = (await local.deps.customCredentialSetRepo.findById({ workspaceId: local.deps.workspaceId, id }))?.vaultRecord;
  } finally { await local.close(); }
  const owner = () => openProjectStore({ sitesHome: path.join(root, "sites"), home: path.join(root, "profile") });
  const reopened = await bootSite({ siteDir, openProjectStore: owner });
  try {
    const resolved = await resolveCustomCredentialByLabel({ repo: reopened.deps.customCredentialSetRepo, sealer: reopened.deps.siteAssistantSecretSealer }, { workspaceId: reopened.deps.workspaceId, label: "hosting" });
    assert.equal(resolved?.connection.token, token);
    assert.deepEqual((await reopened.deps.customCredentialSetRepo.findById({ workspaceId: reopened.deps.workspaceId, id: id! }))?.vaultRecord, before);
    assert.deepEqual(await reopened.deps.projectKeys!.list({}), []);
  } finally { await reopened.close(); }
});
