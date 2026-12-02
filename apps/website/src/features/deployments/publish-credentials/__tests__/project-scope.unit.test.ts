import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import express from "express";
import { createProjectKeys } from "#src/features/project-keys/host-bindings";
import { registerAdminPublishCredentialsRoutes, type AdminPublishCredentialsDeps } from "#src/server/runtime/composition/modules/system-credentials";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { InMemoryPublishCredentialVerificationCache } from "@jini-ai/devops/deploy/site/static-publish/verify";
import { attachedOnlyVault } from "@jini-ai/user-management/project-keys/attached-vault";
import { projectKeyCreateVault } from "@jini-ai/user-management/project-keys/create-vault";
import { fakeAttachments } from "#src/features/project-keys/__tests__/helpers";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { VaultError } from "@jini-ai/core/contracts/vault";

import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { abortGuardedCredentialRepo } from "@jini-ai/integrations/vendor-credentials/abort-guarded-repo";
import { VendorCredentialSetVaultRepo } from "#src/features/vendor-credentials/vault-adapter";
import type { VendorCredentialProjectScope } from "@jini-ai/core/contracts/site/vendor-credentials";
import { createCustomCredential } from "#src/features/custom-credentials/store";
import { CustomCredentialVaultRepo } from "#src/features/custom-credentials/vault-repo";
import { loadBundledDeployTargets } from "../../deploy-targets/__tests__/bundled-deploy-targets.fixture.js";
import { createDbPublishCredentialSource } from '#src/features/deployments/static-publish/__tests__/credential-bindings.support';
import { attachedVaultPolicy, createVaultPolicy } from "#src/features/project-keys/vault-policy";
import { createPublishCredential, listPublishCredentials, resolveDefaultForPublish, updatePublishCredential, type PublishCredentialWriteDeps } from "../store.js";
import { deletePublishCredential, healAccountLabel, PublishCredentialDuplicateLabelError } from "@jini-ai/devops/deploy/site/publish-credentials/store";
import { PublishCredentialValidationError } from "@jini-ai/devops/deploy/site/publish-credentials/store-validation";
import { findPublishCredentialRecord } from "@jini-ai/devops/deploy/site/publish-credentials/store-resolution";

/**
 * @file Publish (deploy) credentials are project-first (owner 2026-10-25), the same rule as custom
 * keys: a save lands in the project store every site of the project shares; a site's own row
 * (existing, or saved "only for this site") wins; no project store (Fly) keeps today's behaviour.
 * Includes the regression item 1 opened: a generic API key saved with "Works for: vercel" lands in
 * the project store, and deploy must still find it. Real AES-GCM, a separate key per store.
 */

const SITE_A = "ws-site-a";
const SITE_B = "ws-site-b";
// Fake secrets built at runtime, never literals that look like a key.
const secret = (name: string) => `${name}-${"x".repeat(8)}-${name.length}1234`;

/** One project store: its vault, keyring and sealer, as `project-store.ts`'s `ProjectVaultScope` exposes. */
function projectStore() {
  const keyring = new InMemoryKeyring();
  return { vault: new InMemoryVaultRepo({}), keyring, sealer: new AesGcmSecretSealer({ keyring }) };
}
type ProjectStoreFixture = Omit<ReturnType<typeof projectStore>, "vault"> & { createVault?: import("@jini-ai/core/contracts/vault").VaultRepoPort; vault: import("@jini-ai/core/contracts/vault").VaultRepoPort };

let ids = 0;
/** One site: its own vault, with both credential stores' project halves over the same project vault
 *  (as `deps.ts`'s `credentialProject` attaches them). */
function site(project?: ProjectStoreFixture) {
  const keyring = new InMemoryKeyring();
  const vault = new InMemoryVaultRepo({});
  const half = <R>(repo: R, createRepo?: R) => project ? { project: { workspaceId: "project", repo, createRepo, sealer: project.sealer, keyring: project.keyring } } : {};
  const vendorProject = project && half(new VendorCredentialSetVaultRepo({ vault: project.vault, kind: "vendor", vendor: true }), project.createVault ? new VendorCredentialSetVaultRepo({ vault: project.createVault, kind: "vendor", vendor: true }) : undefined).project as VendorCredentialProjectScope;
  const deps: PublishCredentialWriteDeps & { clock: ReturnType<typeof createFakeClock> } = {
    repo: new VendorCredentialSetVaultRepo({ vault, kind: "vendor", vendor: true }, vendorProject ? { project: vendorProject } : {}),
    sealer: new AesGcmSecretSealer({ keyring }), keyring, clock: createFakeClock({ startIso: "2026-10-25T00:00:00.000Z" }),
    idGen: { newId: () => `cred-${++ids}` }, loadDeployTargets: loadBundledDeployTargets,
  };
  const customRepo = new CustomCredentialVaultRepo({ vault }, project ? half(new CustomCredentialVaultRepo({ vault: project.vault }), new CustomCredentialVaultRepo({ vault: project.createVault ?? project.vault })) : {});
  const saveApiKey = (workspaceId: string, label: string, token: string, optional: { scope?: string } = {}) =>
    createCustomCredential({ ...deps, repo: customRepo }, { workspaceId, label, worksFor: ["vercel"], category: "general",
      baseUrl: "https://api.vercel.com", connection: { token }, ...optional });
  return { deps, saveApiKey, source: createDbPublishCredentialSource(deps) };
}

const saveVercel = (deps: PublishCredentialWriteDeps, workspaceId: string, label: string, token: string, optional: { scope?: string } = {}) =>
  createPublishCredential(deps, { workspaceId, label, connection: { providerId: "vercel", token }, ...optional });

test("publish replacement requires the trusted card port and rechecks its grant after sealing", async () => {
  const project = projectStore(), attachments = fakeAttachments();
  const saved = await saveVercel(site(project).deps, SITE_A, "Shared", secret("original"));
  await attachments.attach({ siteId: SITE_A, keyId: saved.id, siteName: "A" });
  const view = attachedOnlyVault({ vault: project.vault, attachments, siteId: SITE_A, policy: attachedVaultPolicy });
  const a = site({ ...project, vault: view, createVault: projectKeyCreateVault({ owner: project.vault, view, ...createVaultPolicy }) });
  const half = a.deps.repo.project!;
  const deps = { ...a.deps, repo: new VendorCredentialSetVaultRepo({ vault: a.deps.repo.vault!, kind: "vendor", vendor: true }, { project: {
    ...half, replaceRepo: new VendorCredentialSetVaultRepo({ vault: projectKeyCreateVault({ owner: project.vault, view, ...createVaultPolicy }, { allowReplacement: true }), kind: "vendor", vendor: true }),
  } }) };
  const before = await project.vault.find({ workspaceId: "project", id: saved.id });
  const input = { workspaceId: SITE_A, id: saved.id, connection: { providerId: "vercel", token: secret("rotated") } };
  await assert.rejects(updatePublishCredential(deps, input), /Shared Keys/);
  assert.deepEqual(await project.vault.find({ workspaceId: "project", id: saved.id }), before);
  const seal = project.sealer.seal.bind(project.sealer);
  project.sealer.seal = async input => {
    await attachments.detach({ siteId: SITE_A, keyId: saved.id });
    return seal(input);
  };
  await assert.rejects(updatePublishCredential({ ...deps, allowSharedKeyReplacement: true }, input), /grant|Shared Keys/);
  assert.deepEqual(await project.vault.find({ workspaceId: "project", id: saved.id }), before, "revocation during sealing must preserve the committed key");
});

test("regression: an API key saved with Works for vercel lands in the project and deploy finds it", async () => {
  const project = projectStore();
  const a = site(project);
  const token = secret("api");
  const key = await a.saveApiKey(SITE_A, "Production access", token);
  assert.equal(key.scope, "project");
  assert.equal(await a.deps.repo.findById({ workspaceId: SITE_A, id: key.id }), null, "nothing in the site vault");

  assert.deepEqual(await a.source.isConfigured({ workspaceId: SITE_A, target: "vercel" }), { configured: true, basis: { id: key.id, revision: 1 } });
  assert.deepEqual(await a.source.resolve({ workspaceId: SITE_A, target: "vercel" }), { ok: true, token, credentialId: key.id, basis: { id: key.id, revision: 1 } });
  assert.deepEqual(await a.source.resolve({ workspaceId: SITE_A, target: "vercel", credentialId: key.id }), { ok: true, token, credentialId: key.id, basis: { id: key.id, revision: 1 } });
  // A second site of the same project deploys with it too.
  const b = site(project);
  assert.deepEqual(await b.source.resolve({ workspaceId: SITE_B, target: "vercel" }), { ok: true, token, credentialId: key.id, basis: { id: key.id, revision: 1 } });
  const rows = await listPublishCredentials(b.deps, { workspaceId: SITE_B });
  assert.deepEqual(rows.map(row => [row.id, row.credentialType, row.scope, row.isDefault]), [[key.id, "custom", "project", true]]);
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(token));
});

test("publish-host card (vercel): a save lands in the project store and every site of the project publishes with it", async () => {
  const project = projectStore();
  const a = site(project);
  const token = secret("vercel");
  const saved = await saveVercel(a.deps, SITE_A, "default", token);
  assert.equal(saved.scope, "project");
  assert.equal(saved.isDefault, true);
  assert.equal(await a.deps.repo.findById({ workspaceId: SITE_A, id: saved.id }), null);
  const stored = await project.vault.find({ workspaceId: "project", id: saved.id });
  assert.equal(stored?.kind, "vendor");
  assert.ok(!JSON.stringify(stored).includes(token), "sealed at rest");

  const b = site(project);
  assert.deepEqual(await resolveDefaultForPublish(b.deps, { workspaceId: SITE_B, providerId: "vercel" }),
    // Jini 0.7.5 resolution also returns the vault revision (the basis a later account-label heal needs).
    { id: saved.id, revision: stored!.revision, label: "default", connection: { providerId: "vercel", token } });
});

test("local publish-host credentials override a granted owner key", async () => {
  const project = projectStore(), a = site(project);
  const shared = await saveVercel(a.deps, SITE_A, "default", secret("owner"));
  const local = await saveVercel(a.deps, SITE_A, "own", secret("site"), { scope: "site" });
  assert.equal((await resolveDefaultForPublish(a.deps, { workspaceId: SITE_A, providerId: "vercel" }))?.id, local.id);
});

test("explicit local API keys remain available for publish selection", async () => {
  const a = site(projectStore());
  const local = await a.saveApiKey(SITE_A, "copy", secret("copy"), { scope: "site" });
  assert.ok(local.id);
});

test("invalid publish scopes do not persist a key", async () => {
  const project = projectStore(), a = site(project);
  await assert.rejects(saveVercel(a.deps, SITE_A, "bad", secret("bad"), { scope: "everywhere" }), PublishCredentialValidationError);
  assert.deepEqual(await project.vault.list({ workspaceId: "project", kind: "vendor", ownerKey: "tovu", principalId: null }), []);
});

test("readiness honors an attached project key among non-default peers and refuses an unattached key", async () => {
  const project = projectStore();
  const attachments = fakeAttachments();
  const a = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_A, attachments, policy: attachedVaultPolicy }) });
  const saved = [];
  for (const label of ["Chosen", "Peer", "Unattached"]) {
    saved.push(await createPublishCredential(a.deps, { workspaceId: SITE_A, label,
      connection: { providerId: "vercel", token: secret(label) }, isDefault: false }));
  }
  for (const key of saved.slice(0, 2)) await attachments.attach({ siteId: SITE_A, keyId: key.id, siteName: "A" });
  assert.equal((await a.source.isConfigured({ workspaceId: SITE_A, target: "vercel" })).configured, false);
  const input = { workspaceId: SITE_A, target: "vercel", credentialId: saved[0]!.id };
  assert.deepEqual(await a.source.isConfigured(input), { configured: true, basis: { id: saved[0]!.id, revision: 1 } });
  assert.deepEqual(await a.source.resolve(input), { ok: true, token: secret("Chosen"), credentialId: saved[0]!.id, basis: { id: saved[0]!.id, revision: 1 } });
  assert.equal((await a.source.isConfigured({ ...input, credentialId: saved[2]!.id })).configured, false);
  const b = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_B, attachments, policy: attachedVaultPolicy }) });
  assert.equal((await b.source.isConfigured({ ...input, workspaceId: SITE_B })).configured, false);
});

test("a site-copy request cannot alter an existing shared publish key", async () => {
  const project = projectStore(), a = site(project);
  const saved = await saveVercel(a.deps, SITE_A, "Shared", secret("owner"));
  const before = await project.vault.find({ workspaceId: "project", id: saved.id });
  await saveVercel(a.deps, SITE_A, "Shared", secret("copy"), { scope: "site" });
  assert.deepEqual(await project.vault.find({ workspaceId: "project", id: saved.id }), before);
});

test("create and rename translate hidden project label conflicts without attaching or changing either row", async t => {
  const project = projectStore();
  const attachments = fakeAttachments();
  const a = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_A, attachments, policy: attachedVaultPolicy }) });
  const half = a.deps.repo.project!;
  const rawRepo = new VendorCredentialSetVaultRepo({ vault: project.vault, kind: "vendor", vendor: true });
  const deps = { ...a.deps, repo: new VendorCredentialSetVaultRepo({ vault: a.deps.repo.vault!, kind: "vendor", vendor: true },
    { project: { ...half, createRepo: rawRepo } }) };
  const hidden = await saveVercel(deps, SITE_A, "Taken", secret("hidden"));
  const saved = await saveVercel(deps, SITE_A, "Shared", secret("shared"));
  await attachments.attach({ siteId: SITE_A, keyId: saved.id, siteName: "A" });
  const before = await project.vault.list({ workspaceId: "project", kind: "vendor", ownerKey: "tovu", principalId: null });
  const noInventory = t.mock.method(deps.repo.project!.repo, 'listByVendor', async () => assert.fail('a conflict must not enumerate hidden owner keys'));
  await assert.rejects(() => saveVercel(deps, SITE_A, "Taken", secret("again")), PublishCredentialDuplicateLabelError);
  await assert.rejects(updatePublishCredential(deps, { workspaceId: SITE_A, id: saved.id, label: "Taken" }), /Shared Keys/);
  noInventory.mock.restore();
  assert.deepEqual(await project.vault.list({ workspaceId: "project", kind: "vendor", ownerKey: "tovu", principalId: null }), before);
  assert.equal(await attachments.isAttached({ siteId: SITE_A, keyId: hidden.id }), false);
  assert.deepEqual((await listPublishCredentials(deps, { workspaceId: SITE_A })).map(row => row.id), [saved.id]);
});

test("a stale project update remains a CAS conflict when no other row owns the requested label", async t => {
  const project = projectStore();
  const a = site(project);
  const saved = await saveVercel(a.deps, SITE_A, "Shared", secret("shared"));
  const before = await project.vault.find({ workspaceId: "project", id: saved.id });
  const conflict = new VaultError({ code: "conflict" });
  t.mock.method(project.vault, "put", async () => { throw conflict; });
  await assert.rejects(updatePublishCredential(a.deps, { workspaceId: SITE_A, id: saved.id, label: "Shared" }),
    (error: unknown) => error === conflict);
  assert.deepEqual(await project.vault.find({ workspaceId: "project", id: saved.id }), before);
});

test("update, heal and delete change a project row where it lives, through the abort guard", async () => {
  const project = projectStore();
  const a = site(project);
  const saved = await saveVercel(a.deps, SITE_A, "default", secret("first"));
  const guarded = { ...a.deps, repo: abortGuardedCredentialRepo({ store: a.deps.repo, signal: new AbortController().signal }) };
  const updated = await updatePublishCredential(guarded, { workspaceId: SITE_A, id: saved.id, label: "renamed", connection: { providerId: "vercel", token: secret("second") } });
  assert.deepEqual([updated.label, updated.scope], ["renamed", "project"]);
  assert.deepEqual((await resolveDefaultForPublish(site(project).deps, { workspaceId: SITE_B, providerId: "vercel" }))?.connection, { providerId: "vercel", token: secret("second") });

  // Jini 0.7.5 heals only against the verifier's basis; the row lives in the project vault.
  const projectRow = await project.vault.find({ workspaceId: "project", id: saved.id });
  assert.ok(projectRow);
  await healAccountLabel(a.deps, { workspaceId: SITE_A, id: saved.id, accountLabel: "acme", expectedBasis: { id: saved.id, revision: projectRow.revision } });
  assert.equal((await findPublishCredentialRecord(a.deps, { workspaceId: SITE_A, id: saved.id }))?.accountLabel, "acme");

  await deletePublishCredential(guarded, { workspaceId: SITE_A, id: saved.id });
  assert.equal(await project.vault.find({ workspaceId: "project", id: saved.id }), null);
  assert.equal(await findPublishCredentialRecord(a.deps, { workspaceId: SITE_A, id: saved.id }), null);
});

test("no project store (Fly): saves stay in the site vault and summaries carry no scope", async () => {
  const a = site();
  const token = secret("fly");
  const saved = await saveVercel(a.deps, SITE_A, "default", token);
  assert.equal("scope" in saved, false);
  assert.ok(await a.deps.repo.findById({ workspaceId: SITE_A, id: saved.id }));
  assert.deepEqual(await a.source.resolve({ workspaceId: SITE_A, target: "vercel" }), { ok: true, token, credentialId: saved.id, basis: { id: saved.id, revision: 1 } });
  await deletePublishCredential(a.deps, { workspaceId: SITE_A, id: saved.id });
  assert.equal(await a.deps.repo.findById({ workspaceId: SITE_A, id: saved.id }), null);
});


test("deploy inventory and default selection see attached keys only; create returns its hidden saved row", async () => {
  const project = projectStore(); const attachments = fakeAttachments();
  const a = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_A, attachments, policy: attachedVaultPolicy }) });
  const saved = await saveVercel(a.deps, SITE_A, "attached-only", secret("publish"));
  assert.equal(saved.scope, "project");
  assert.equal(await findPublishCredentialRecord(a.deps, { workspaceId: SITE_A, id: saved.id }), null);
  assert.equal(await resolveDefaultForPublish(a.deps, { workspaceId: SITE_A, providerId: "vercel" }), null);
  await attachments.attach({ siteId: SITE_A, keyId: saved.id, siteName: "A" });
  assert.equal((await resolveDefaultForPublish(a.deps, { workspaceId: SITE_A, providerId: "vercel" }))?.connection.token, secret("publish"));
  const b = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_B, attachments, policy: attachedVaultPolicy }) });
  assert.deepEqual(await listPublishCredentials(b.deps, { workspaceId: SITE_B }), []);
  await attachments.detach({ siteId: SITE_A, keyId: saved.id });
  assert.deepEqual(await listPublishCredentials(a.deps, { workspaceId: SITE_A }), []);
});


test('a Deployments-page save attaches its project key to this site and survives a list reload, without attaching another site', async t => {
  const routeErrors = createRouteIncidentReporter().errors;
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 401 }));
  const project = projectStore();
  const attachments = fakeAttachments();
  const a = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_A, attachments, policy: attachedVaultPolicy }) });
  const b = site({ ...project, createVault: project.vault, vault: attachedOnlyVault({ vault: project.vault, siteId: SITE_B, attachments, policy: attachedVaultPolicy }) });
  const keys = createProjectKeys({ vault: project.vault, attachments, siteId: SITE_A, siteName: 'A', transaction: async ({ run }) => run(),
    providerUsage: async () => ({ store: 'project', usedByThisSite: false, usedBy: [] }), reapply: async () => 'now' });
  let rejectAttachment = false;
  const app = express();
  registerAdminPublishCredentialsRoutes({ errors: routeErrors, app, deps: {
    observability: createNoopObservabilityPort({}), publishExecutionMode: "hosted-api-only",
    workspaceId: SITE_A, authorize: async () => ({ allowed: true, reason: 'test' }), clock: a.deps.clock, idGen: a.deps.idGen,
    vendorCredentialSetRepo: a.deps.repo, siteAssistantSecretSealer: a.deps.sealer, siteAssistantSecretKeyring: a.deps.keyring,
    loadDeployTargets: loadBundledDeployTargets, publishCredentialVerificationCache: new InMemoryPublishCredentialVerificationCache(),
    projectKeys: { ...keys, use: async (input, options) => {
      assert.equal((await project.vault.find({ workspaceId: 'project', id: input.keyId }))?.isDefault, false, 'non-default before attachment');
      if (rejectAttachment) throw new Error('attachment unavailable');
      return keys.use(input, options);
    } },
  } });
  const path = '/api/admin/v1/workspaces/:workspaceId/system/publish/credentials';
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: 'owner' };
  await extractRouteHandler(app, 'post', path)({ params: { workspaceId: SITE_A }, body: { label: 'Production', connection: { providerId: 'vercel', token: secret('publish') } } }, res);
  assert.equal(capture.statusCode, 201);
  const id = (capture.jsonBody as { credential: { id: string } }).credential.id;
  const reload = createCapturingResponse(); reload.res.locals.principal = { id: 'owner' };
  await extractRouteHandler(app, 'get', path)({ params: { workspaceId: SITE_A } }, reload.res);
  assert.deepEqual((reload.capture.jsonBody as { credentials: { id: string }[] }).credentials.map(row => row.id), [id]);
  assert.equal(await attachments.isAttached({ siteId: SITE_A, keyId: id }), true);
  assert.equal(await attachments.isAttached({ siteId: SITE_B, keyId: id }), false);
  assert.deepEqual(await listPublishCredentials(b.deps, { workspaceId: SITE_B }), []);
  assert.doesNotMatch(JSON.stringify(reload.capture.jsonBody), new RegExp(secret('publish')));
  const own = createCapturingResponse(); own.res.locals.principal = { id: 'owner' };
  await extractRouteHandler(app, 'post', path)({ params: { workspaceId: SITE_A }, body: { scope: 'site', label: 'Only A', connection: { providerId: 'vercel', token: secret('own') } } }, own.res);
  // Item 25 retains independently owned site keys; only shared saves acquire owner grants.
  assert.equal(own.capture.statusCode, 201);
  const localId = (own.capture.jsonBody as { credential: { id: string } }).credential.id;
  assert.equal(await project.vault.find({ workspaceId: 'project', id: localId }), null);
  assert.deepEqual(await attachments.usersOf({ keyId: localId }), []);
  assert.equal((await listPublishCredentials(a.deps, { workspaceId: SITE_A })).some(row => row.id === localId), true);
  assert.deepEqual(await listPublishCredentials(b.deps, { workspaceId: SITE_B }), []);
  rejectAttachment = true;
  const failed = createCapturingResponse(); failed.res.locals.principal = { id: 'owner' };
  await extractRouteHandler(app, 'post', path)({ params: { workspaceId: SITE_A }, body: { label: 'Unattached', connection: { providerId: 'vercel', token: secret('orphan') } } }, failed.res);
  assert.equal(failed.capture.statusCode, 500);
  const orphan = (await project.vault.list({ workspaceId: 'project', kind: 'vendor', ownerKey: 'tovu', principalId: null })).find(row => row.label === 'Unattached')!;
  assert.equal(orphan.isDefault, false);
  assert.deepEqual(await attachments.usersOf({ keyId: orphan.id }), []);
});

test("a projectKeyCreateVault conflict maps to PublishCredentialDuplicateLabelError", async () => {
  const project = projectStore();
  await saveVercel(site(project).deps, SITE_A, "Taken", secret("first"));
  const view = attachedOnlyVault({ vault: project.vault, attachments: fakeAttachments(), siteId: SITE_B, policy: attachedVaultPolicy });
  const b = site({ ...project, vault: view, createVault: projectKeyCreateVault({ owner: project.vault, view, ...createVaultPolicy }) });
  await assert.rejects(saveVercel(b.deps, SITE_B, "Taken", secret("second")), error =>
    error instanceof PublishCredentialDuplicateLabelError && error.message.includes("P25_KEY_CREATE_CONFLICT"));
});
