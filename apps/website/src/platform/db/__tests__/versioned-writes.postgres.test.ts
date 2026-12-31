import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sql } from "kysely";
import { assertVersionedWrite, RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import { SqlUserRepo } from "@jini-ai/user-management/identity/repo";
import { SqlRoleRepo, SqlPolicyRepo } from "@jini-ai/user-management/identity/repo.authorization";
import { workspaceRepoFor } from "@jini-ai/cms/workspace/sql";
import { WORKSPACE_TABLES } from "@jini-ai/cms/workspace/site/repo.sqlite";
import { createDomainBindingStore, type DomainBinding } from "@jini-ai/devops/dns/site/binding.repo";
import type { MediaRecord } from "@jini-ai/cms/media";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { SqlSecretsVaultRepo, type SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import { SqlExternalMcpServerRepo } from "@jini-ai/mcp/federation/hosted/external-mcp-repo";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { externalMcpVaultPorts } from "#src/features/external-mcp/external-mcp-vault";
import { createPageHtmlStatements } from "#src/features/pages/html-document-store.sqlite";
import { contentTypeRepoFor } from "#src/features/content-types/content-type-repo";
import { schemaErasedKernel, type ContentKernel } from "../content-kernel.js";
import { DOMAIN_BINDINGS_STATEMENTS } from "../migrations/0024_domain_bindings.js";
import { DOMAIN_BINDING_VERSION_STATEMENTS } from "../migrations/0026_domain_binding_version.js";
import { SqlMediaRepo } from "../repos/media-repo.js";
import { webhookSubscriptionsOn } from "./webhook-adapters.js";
import { openPostgresContentionFixture, waitForPostgresLock } from "./postgres-contention.js";

const workspaceId = "ws";
const now = "2026-12-01T00:00:00.000Z";
const basis = { expectedVersion: 1 };
const workspace = { id: workspaceId, name: "Original", slug: "original", createdAt: now, version: 1 };
const workspaceRepo = (store: ContentKernel) => workspaceRepoFor({ kernel: schemaErasedKernel({ store }), tables: WORKSPACE_TABLES });

async function fixture(t: TestContext, name: string) {
  const db = openPostgresContentionFixture({ database: `version_race_${name}`, t });
  await workspaceRepo(db.first).insert(workspace);
  return db;
}

type Connections = Awaited<ReturnType<typeof fixture>>;
type Edit = (store: ContentKernel, value: string) => Promise<unknown>;

// Repos either report a missed conditional update or throw a typed conflict.
// Observe the loser immediately, but only await it once the winner has committed.
async function race(db: Connections, edit: Edit, result: "conflict" | "boolean", event: "transactionid" | "advisory" = "transactionid") {
  const { pending } = await db.first.transaction(async () => {
    const winner = await edit(db.first, "first");
    if (result === "boolean") assert.equal(winner, true);
    const contender = edit(db.second, "second");
    const pending = result === "boolean"
      ? contender.then(applied => assert.equal(applied, false))
      : assert.rejects(contender, { name: RecordVersionConflictError.name, expectedVersion: 1, currentVersion: 2 });
    void pending.catch(() => {});
    await waitForPostgresLock({ observer: db.observer, event });
    return { pending };
  });
  await pending;
}

test("postgres: only the first workspace rename commits", async t => {
  const db = await fixture(t, "workspace");
  await race(db, (store, name) => workspaceRepo(store).update({ ...workspace, name, version: 2 }, basis), "conflict");
  assert.deepEqual(await workspaceRepo(db.second).findById({ id: workspaceId }), { ...workspace, name: "first", version: 2 });
});

test("postgres: only the first user edit commits", async t => {
  const db = await fixture(t, "users");
  const repo = (store: ContentKernel) => new SqlUserRepo({ kernel: schemaErasedKernel({ store }), table: "identity_users", assertVersionedWrite });
  const user = { workspaceId, principalId: "editor", username: "original", passwordHash: "fixture", version: 1 };
  await repo(db.first).save(user);
  await race(db, (store, username) => repo(store).save({ ...user, username }, basis), "conflict", "advisory");
  const saved = await repo(db.second).findByPrincipalId({ workspaceId, principalId: user.principalId });
  assert.deepEqual([saved?.username, saved?.version], ["first", 2]);
});

test("postgres: only the first role edit commits", async t => {
  const db = await fixture(t, "roles");
  const repo = (store: ContentKernel) => new SqlRoleRepo({ kernel: schemaErasedKernel({ store }), table: "roles", assertVersionedWrite });
  const role = { workspaceId, id: "role", name: "original", isBuiltin: false, version: 1 };
  await repo(db.first).save(role);
  await race(db, (store, name) => repo(store).save({ ...role, name }, basis), "conflict", "advisory");
  assert.deepEqual(await repo(db.second).findById({ workspaceId, id: role.id }), { ...role, name: "first", version: 2 });
});

test("postgres: only the first policy edit commits", async t => {
  const db = await fixture(t, "policies");
  const repo = (store: ContentKernel) => new SqlPolicyRepo({ kernel: schemaErasedKernel({ store }), table: "policies", assertVersionedWrite });
  const policy = { workspaceId, id: "policy", name: "original", description: "original", isFrozen: false, isBuiltin: false, version: 1 };
  await repo(db.first).save(policy);
  await race(db, (store, name) => repo(store).save({ ...policy, name, description: name }, basis), "conflict", "advisory");
  assert.deepEqual(await repo(db.second).findById({ workspaceId, id: policy.id }), { ...policy, name: "first", description: "first", version: 2 });
});

test("postgres: only the first subscription edit commits", async t => {
  const db = await fixture(t, "webhooks");
  const record = { id: "sub", workspaceId, ownerPrincipalId: "owner", label: "Original",
    targetUrl: "https://example.com/hook", topics: ["post.created"], secretVersion: 1,
    previousSecretVersion: null, status: "active" as const, createdByPrincipalId: "owner", createdByPluginId: null,
    createdAt: now, updatedAt: now, disabledAt: null, version: 1 };
  await webhookSubscriptionsOn({ kernel: db.first }).save(record);
  await race(db, (kernel, label) => webhookSubscriptionsOn({ kernel }).save({ ...record, label, version: 2 }, basis), "conflict");
  const saved = await webhookSubscriptionsOn({ kernel: db.second }).findById({ workspaceId, id: record.id });
  assert.deepEqual([saved?.label, saved?.version], ["first", 2]);
});

test("postgres: only the first content type edit commits", async t => {
  const db = await fixture(t, "types");
  const type = { workspaceId, key: "recipe", label: "Original", fields: [], status: "active" as const, version: 1, tombstonedAt: null };
  await contentTypeRepoFor({ store: db.first }).save(type);
  await race(db, (store, label) => contentTypeRepoFor({ store }).saveIfVersion({ ...type, label, version: 2 }, 1), "boolean");
  const saved = await contentTypeRepoFor({ store: db.second }).findByKey({ workspaceId, key: type.key });
  assert.deepEqual([saved?.label, saved?.version], ["first", 2]);
});

test("postgres: only the first media edit commits", async t => {
  const db = await fixture(t, "media");
  const original: MediaRecord = { workspaceId, id: "photo", kind: "media", slug: "photo", title: "Original",
    originalFilename: null, alt: "", caption: "", credit: "", source: { sha256: "a".repeat(64) }, status: "active",
    createdAt: now, updatedAt: now, version: 1, width: null, height: null, cssClass: null, htmlAttributes: null, captions: null };
  await new SqlMediaRepo(db.first).save(original);
  await race(db, async (store, title) => {
    const record = { ...original, title, version: 2 };
    return (await new SqlMediaRepo(store).saveIfVersion({ record, ifVersion: 1 })).applied;
  }, "boolean", "advisory");
  const saved = await new SqlMediaRepo(db.second).findById({ workspaceId, id: original.id });
  assert.deepEqual([saved?.title, saved?.version], ["first", 2]);
});

test("postgres: only the first domain binding edit commits", async t => {
  const db = await fixture(t, "domains");
  // The transfer schema excludes site-local DNS state. Use its actual table definitions.
  for (const statement of [...DOMAIN_BINDINGS_STATEMENTS, ...DOMAIN_BINDING_VERSION_STATEMENTS]) {
    await db.first.execute(sql.raw(statement));
  }
  const repo = (kernel: ContentKernel) => createDomainBindingStore({ kernel, sql, workspaceId });
  const binding: DomainBinding = { hostname: "www.example.com", providerId: "manual", zone: "example.com", requirements: [],
    status: "pending", delegation: "delegated", attempt: 0, startedAt: now, nextCheckAt: now, lastCheckedAt: now,
    lastResult: { state: "pending" }, version: 1 };
  assert.equal(await repo(db.first).put({ binding, now, expectedVersion: null }), true);
  await race(db, (store, providerId) => repo(store).put({ binding: { ...binding, providerId, version: 2 }, now, ...basis }), "boolean");
  assert.deepEqual(await repo(db.second).get({ hostname: binding.hostname }), { ...binding, providerId: "first", version: 2 });
});

function serverRepo(store: ContentKernel) {
  return new SqlExternalMcpServerRepo({
    kernel: { ...schemaErasedKernel({ store }), query: statement => store.query(statement) },
    vaultRepo: new SqlSecretsVaultRepo({ kernel: store as unknown as KyselyKernel<SecretsVaultDatabase> }),
    tables: { servers: "external_mcp_servers", vault: "secrets_vault" }, vaultErrors: externalMcpVaultPorts.vaultErrors,
  });
}

test("postgres: only the first external server edit commits", async t => {
  const db = await fixture(t, "servers");
  const key = { workspaceId, serverId: "server" };
  const original: ExternalMcpServerRecord = { ...key, label: "Source", provisionedByPluginId: null,
    transport: "streamable_http", authMode: "none", enabled: true, command: null, url: "https://example.test/mcp", args: null,
    allowedToolNames: "[]", writeAllowedToolNames: "[]", writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null,
    envNames: null, sealedEnv: null, oauthProviderId: null, oauthGrant: null, oauthClientId: null, oauthEndpointsJson: null,
    oauthScopesJson: null, oauthStatus: null, oauthExpiresAt: null, oauthTokenEnvName: null, oauthRefreshLeaseUntil: null,
    sealedOAuth: null, aadVersion: 1, oauthAadVersion: 1, createdAt: now, updatedAt: now, version: 1 };
  assert.equal(await serverRepo(db.first).insert({ record: original }), true);
  const replaces = { sealedEnv: null, sealedOAuth: null };
  await race(db, (store, label) => serverRepo(store).updateIfVersion({ record: { ...original, label }, ...basis, replaces }), "boolean", "advisory");
  const saved = await serverRepo(db.second).findByServerId(key);
  assert.deepEqual([saved?.label, saved?.version], ["first", 2]);
});

test("postgres: a waiting HTML page edit cannot replace the first body", async t => {
  const db = await fixture(t, "html");
  const scope = { workspaceId, postId: "page" };
  await db.first.run(query => query.insertInto("posts").values({
    workspace_id: workspaceId, id: scope.postId, slug: "page", title: "Page", kind: "page", status: "draft",
    body_format: "html", body_json: null, body_html: "<p>Original</p>", version: 1, updated_at: now,
  }).execute());
  const { pending } = await db.first.transaction(async () => {
    const edit = (kernel: ContentKernel, html: string) => createPageHtmlStatements({ kernel }).update({
      scope, allowedKinds: new Set(["page"]), guard: { version: 1, liveHtmlOnly: true },
      set: { body_html: html, version: 2, updated_at: now },
    });
    assert.equal(await edit(db.first, "<p>First</p>"), 1);
    const pending = edit(db.second, "<p>Second</p>");
    void pending.catch(() => {});
    await waitForPostgresLock({ observer: db.observer, event: "transactionid" });
    return { pending };
  });
  assert.equal(await pending, 0);
  const saved = await createPageHtmlStatements({ kernel: db.second }).readBody({ scope });
  assert.deepEqual([saved?.body_html, saved?.version], ["<p>First</p>", 2]);
});
