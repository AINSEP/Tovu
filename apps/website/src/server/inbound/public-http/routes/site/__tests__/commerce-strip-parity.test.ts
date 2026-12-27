import { createCoreTableCatalog } from "#src/server/runtime/composition/database-transfer-adapters";
import { outboxEventValues } from "@jini-ai/db/events";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test } from "node:test";

import { sql } from "kysely";
import type { SiteProduct } from "@jini-ai/cms/public-http/http/site/render-context";
type Product = SiteProduct & { version?: number };
type StoreApi = { listProducts(): Promise<Product[]>; findProduct(required: { idOrSlug: string }): Promise<Product | null> };
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildRouteManifest } from "#src/features/site-export/route-manifest";
import { collectTransferTables } from '#src/features/database-transfer/__tests__/table-catalog.support';
import { classifyAllCoreColumns } from "#src/platform/db/migration/manifest";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { KernelUserPurge } from "@jini-ai/user-management/identity/sql/kernel-user-purge";
import { buildTrashRegistry } from "#src/features/trash/registry";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import { createMemberTrashAdapter } from "@jini-ai/cms/trash/site/adapters/member-credential-sql";
import { createUserTrashAdapter } from "@jini-ai/user-management/identity/sql/kernel-user-trash-adapter";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { describeEachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { resolveStorefrontProducts } from "@jini-ai/cms/public-http/routes/site/products";
import { createCommerceSiteTestApp, type CommerceSiteTestDeps } from "./commerce-site-app.js";

/**
 * @file Commerce-strip parity (DBMERGE-PLAN §2d): step 0011 (57291a25b) dropped the six empty core
 * `commerce_*` tables, the optional core-catalog path in `resolveStorefrontProducts` and the
 * `commerce_orders` blocker on member Trash. Pre-strip, the production composition never wired the
 * core catalog (`createRouteDeps()` at 4570fce9d sets no `commerceProductRepo`/`commercePriceRepo`),
 * so the store plugin was always what rendered; and the blocker counted rows in a table no site ever
 * filled. These tests pin that every outcome stayed the same, and that the transfer catalog and the
 * manifest's classification lost exactly the six tables, allowing the explicitly pinned later
 * schema additions below. The pre-strip catalog and classification
 * are `__fixtures__/commerce-strip-parity.golden.json` (`capture-commerce-strip-golden.ts`).
 */
const COMMERCE = ["commerce_order_items", "commerce_orders", "commerce_prices", "commerce_product_images", "commerce_products", "commerce_webhook_events"];
/** Folded into `secrets_vault` by 0012 (9b20083b6), after the strip; pinned by `vault-boundary-parity.test.ts`. */
const VAULT_RETIRED = ["site_assistant_credentials", "admin_execution_credentials", "media_provider_credentials", "custom_credential_sets",
  "publish_content_peers", "database_transfer_destinations", "vendor_credential_sets", "source_control_credential_sets", "publish_credential_sets",
  "oauth_pending_authorizations"];
/** 0012 moved the MCP server's sealed columns into the vault, leaving two pointers behind. */
const MCP_SEALED = ["sealed_key_id", "sealed_ciphertext", "sealed_nonce", "sealed_alg", "aad_version",
  "oauth_sealed_key_id", "oauth_sealed_ciphertext", "oauth_sealed_nonce", "oauth_sealed_alg", "oauth_aad_version"];
const MCP_POINTERS = ["env_secret_id", "oauth_secret_id"];

// Preserve the historical golden: these later migrations add columns, never exemptions from parity.
// f6de81431 (0014), 14f5085fd (0015), c29687fd7 (0016/0017).
// 50253e2d (0042): the optimistic-concurrency `version` column on six editable tables (`before: null` appends).
// 75a9c5584 (0043) and 7c1784a90 (0044): who created a webhook subscription, a campaign or a post.
// d92529881 (0045) and 76fb9bf80 (0046): media captions and description. 9f3f95b66 (0047): change-set
// actor kind. 0048: the blob purge reason. 05cc51fc3 (0050): typed attribution on the Trash and revision ledgers.
const LATER_COLUMNS: Record<string, ReadonlyArray<{ before: string | null; classes: Record<string, string> }>> = {
  asset_blobs: [{ before: "content_type", classes: { document_owned: "boolean-flag" } }, { before: null, classes: { purge_reason: "plain-text" } }],
  media: [{ before: "title", classes: { kind: "plain-text", original_filename: "plain-text" } },
    { before: null, classes: { captions_media_id: "plain-text", captions_srclang: "plain-text", captions_label: "plain-text", description: "plain-text" } }],
  publish_history: [{ before: "published_at", classes: { credential_id: "plain-text", config_fields_json: "json-text", kind: "plain-text" } }],
  webhook_subscriptions: [{ before: "disabled_at", classes: { version: "plain-integer" } }, { before: "created_at", classes: { created_by_kind: "plain-text" } }],
  newsletter_campaigns: [{ before: "created_at", classes: { created_by_kind: "plain-text" } }],
  posts: [{ before: "featured_media_id", classes: { created_by_kind: "plain-text" } }],
  change_sets: [{ before: "status", classes: { actor_kind: "plain-text" } }],
  trashed_items: [{ before: null, classes: { actor_kind: "plain-text", actor_id: "plain-text" } }],
  post_revisions: [{ before: null, classes: { actor_kind: "plain-text" } }],
  taxonomy_revisions: [{ before: null, classes: { actor_kind: "plain-text" } }],
  policies: [{ before: null, classes: { version: "plain-integer" } }],
  roles: [{ before: null, classes: { version: "plain-integer" } }],
  workspaces: [{ before: null, classes: { version: "plain-integer" } }],
};

// Later migrations' whole tables, pinned column by column the same way: copied tables enter the
// transfer catalog in copy order before `before`; `form_receiver_pulls` is classified but never
// copied (`database-transfer/exclusions.ts` says why). a8bce53c8 (0018), 6bee1800b (0019).
const LATER_TABLES: Record<string, { before: string | null; classes: Record<string, string> }> = {
  // 0044 (agent pause hold): a copy keeps the hold, so agent-made work stays paused until a person approves the resume.
  // The golden's first table is the tool-attempt audit trail; copy order is by name among independent tables, so the hold leads it.
  agent_pause_holds: { before: "agent_tool_attempts", classes: { workspace_id: "plain-text", held_since: "plain-text" } },
  // 0048: the journal of queued blob deletions.
  blob_gc_journal: { before: "change_set_items", classes: { workspace_id: "plain-text", storage_key: "plain-text", sha256: "plain-text",
    kind: "plain-text", reason: "plain-text", journaled_at: "utc-timestamp-text", attempts: "plain-integer",
    next_attempt_at: "utc-timestamp-text", last_error: "plain-text" } },
  form_delivery_jobs: { before: "form_submissions", classes: { job_id: "plain-text", workspace_id: "plain-text", submission_id: "plain-text",
    binding_id: "plain-text", adapter_id: "plain-text" } },
  form_delivery_plans: { before: "form_submissions", classes: { workspace_id: "plain-text", submission_id: "plain-text", form_id: "plain-text" } },
  form_receiver_pulls: { before: null, classes: { workspace_id: "plain-text", receiver_key: "plain-text", lease_token: "plain-text",
    lease_expires_at: "utc-timestamp-text", last_started_at: "utc-timestamp-text" } },
  form_submission_remote_receipts: { before: "form_submissions", classes: { workspace_id: "plain-text", destination_key: "plain-text",
    remote_id: "plain-text", submission_id: "plain-text", imported_at: "utc-timestamp-text" } },
  // 8bfa8b040 (0035): provider subject associations, with no bearer credentials.
  member_external_identities: { before: "member_revisions", classes: { id: "plain-text", workspace_id: "plain-text",
    member_id: "plain-text", provider_id: "plain-text", issuer: "plain-text", subject: "plain-text",
    linked_at: "utc-timestamp-text", unlinked_at: "utc-timestamp-text" } },
  // 0039–0041: owner login material is classified, but exclusions.ts forbids transferring it.
  owner_recovery_codes: { before: null, classes: { workspace_id: "plain-text", principal_id: "plain-text", code_hash: "plain-text" } },
  owner_mfa_factors: { before: null, classes: { workspace_id: "plain-text", principal_id: "plain-text",
    sealed_secret: "plain-text", last_step: "plain-integer" } },
  owner_mfa_pending: { before: null, classes: { token_hash: "plain-text", workspace_id: "plain-text", principal_id: "plain-text",
    purpose: "plain-text", sealed_secret: "plain-text", expires_at: "plain-integer", attempts: "plain-integer" } },
  owner_passkeys: { before: null, classes: { workspace_id: "plain-text", credential_id: "plain-text", principal_id: "plain-text",
    public_key: "plain-text", counter: "plain-integer", rp_id: "plain-text" } },
  // 7c1784a90 (0044): one row per workspace while its agents are paused.
  agent_pause_holds: { before: "agent_tool_attempts", classes: { workspace_id: "plain-text", held_since: "plain-text" } },
  // 0048: blobs waiting for garbage collection, with their retry state.
  blob_gc_journal: { before: "change_set_items", classes: { workspace_id: "plain-text", storage_key: "plain-text", sha256: "plain-text",
    kind: "plain-text", reason: "plain-text", journaled_at: "utc-timestamp-text", attempts: "plain-integer",
    next_attempt_at: "utc-timestamp-text", last_error: "plain-text" } },
};

// Classified but never copied (`member_magic_tokens` is a login table in `database-transfer/exclusions.ts`),
// so only the classification parity sees it. 0032 (new-address sign-in challenge email).
// b9d3b37b3 (0034) adds member passwords and code challenges; members now stays behind in a copy.
const LATER_UNCOPIED_COLUMNS: Record<string, Record<string, string>> = {
  members: { password_hash: "plain-text" },
  member_magic_tokens: { email: "plain-text", code_hash: "plain-text", failed_attempts: "plain-integer" },
  // 0042 again, for the two tables a copy never carries.
  identity_users: { version: "plain-integer" },
  external_mcp_servers: { version: "plain-integer" },
};

const golden = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__/commerce-strip-parity.golden.json"), "utf8")) as {
  transfer: Record<string, string[]>; classes: Record<string, Record<string, string>>;
};

const products: Product[] = [
  { id: "prod-1", slug: "classic-boxy-tee", title: "Classic Boxy Tee", price: 3500, stock: 5, version: 1 },
  { id: "prod-2", slug: "canvas-tote", title: "Canvas Tote", price: 1800, stock: 2, version: 3 },
];
const commerceCatalog: StoreApi = { listProducts: async () => products, findProduct: async ({ idOrSlug }) => products.find(product => product.id === idOrSlug) ?? products.find(product => product.slug === idOrSlug) ?? null };

describe("storefront under the production composition", () => {
  async function startServer() {
    const server = createServer(createCommerceSiteTestApp({ ...createRouteDeps(), commerceCatalog }));
    server.listen(0);
    await once(server, "listening");
    return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  test("/products renders exactly the store plugin's products, the pre-strip fallback", async (t) => {
    const deps = createRouteDeps();
    assert.equal("commerceProductRepo" in deps || "commercePriceRepo" in deps, false, "the core catalog was never wired");
    assert.deepEqual(await resolveStorefrontProducts({ list: commerceCatalog.listProducts.bind(commerceCatalog) }), products);
    const { server, baseUrl } = await startServer();
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const res = await fetch(`${baseUrl}/products`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Classic Boxy Tee/);
    assert.match(html, /Canvas Tote/);
  });

  test("/products/:id finds a store product by id or slug; an unknown one is a 404", async (t) => {
    const { server, baseUrl } = await startServer();
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    for (const path of ["/products/prod-2", "/products/canvas-tote"]) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(await res.text(), /Canvas Tote/, path);
    }
    const missing = await fetch(`${baseUrl}/products/not-a-product`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /product not found/);
  });

  test("the static-export route manifest lists the same product routes", async () => {
    // `resolveStorefrontProducts` is a closure over the composed object: mutate it, never spread it.
    const deps = createRouteDeps() as ReturnType<typeof createRouteDeps> & CommerceSiteTestDeps;
    deps.commerceCatalog = commerceCatalog;
    const { routes } = await buildRouteManifest(deps);
    assert.deepEqual(routes.filter(route => route.kind === "product-list" || route.kind === "product"), [
      { path: "/products", kind: "product-list", label: "products" },
      { path: "/products/classic-boxy-tee", kind: "product", label: "Classic Boxy Tee" },
      { path: "/products/canvas-tote", kind: "product", label: "Canvas Tote" },
    ]);
  });
});

const WS = "ws-commerce-strip";
const T0 = "2026-09-01T00:00:00.000Z";
const AT = "2026-10-11T12:00:00.000Z";
const EXPIRES = "2027-01-01T00:00:00.000Z";
const TABLES = ["workspaces", "members", "member_sessions", "member_magic_tokens", "principals", "identity_users", "sessions",
  "principal_roles", "principal_policies", "api_keys", "setting_values_user", "outbox_events"];

async function count(kernel: ContentKernel, table: string): Promise<number> {
  const [row] = await kernel.query<{ n: number | string }>(sql`SELECT count(*) AS n FROM ${sql.table(table)}`);
  return Number(row.n);
}

async function seed(kernel: ContentKernel): Promise<void> {
  await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES (${WS}, ${WS}, ${WS}, ${T0})`);
  await kernel.execute(sql`INSERT INTO members (id, workspace_id, email, status, fields_json, created_at, updated_at, version)
    VALUES ('member-1', ${WS}, 'member-1@example.test', 'active', '{}', ${T0}, ${T0}, 1)`);
  await kernel.execute(sql`INSERT INTO member_sessions (id, workspace_id, member_id, token_hash, created_at, expires_at)
    VALUES ('session-1', ${WS}, 'member-1', 'hash-member-1', ${T0}, ${EXPIRES})`);
  await kernel.execute(sql`INSERT INTO member_magic_tokens (id, workspace_id, member_id, token_hash, purpose, created_at, expires_at)
    VALUES ('link-1', ${WS}, 'member-1', 'link-hash-1', 'sign_in', ${T0}, ${EXPIRES})`);
  await kernel.execute(sql`INSERT INTO principals (id, workspace_id, kind, display_name, status, disabled_at, created_at)
    VALUES ('u-1', ${WS}, 'user', 'Departing', 'active', NULL, ${T0})`);
  await kernel.execute(sql`INSERT INTO identity_users (principal_id, workspace_id, username, password_hash) VALUES ('u-1', ${WS}, 'departing', 'x')`);
  await kernel.execute(sql`INSERT INTO sessions (id, workspace_id, principal_id, token_hash, created_at, expires_at)
    VALUES ('sess-u-1', ${WS}, 'u-1', 'hash-u-1', ${T0}, ${EXPIRES})`);
}

describeEachDialect("trash and purge on a database migrated past 0011", { tables: TABLES, make: (kernel: ContentKernel) => kernel }, (make) => {
  test("a member with live credentials moves to Trash and purges, as it did with no orders before the strip", async () => {
    const kernel = make();
    await seed(kernel);
    // The table the old blocker counted is gone: keeping that blocker would now fail every purge.
    await assert.rejects(kernel.query(sql`SELECT count(*) AS n FROM commerce_orders`));
    const entry = buildTrashRegistry().get("member")!;
    assert.equal(entry.blocker, undefined);
    const member = createMemberTrashAdapter({ adapter: createTableTrashAdapter({ entry, kernel, tables: TRASH_TABLES }), db: schemaErasedKernel({ store: kernel }), tables: { members: "members", sessions: "member_sessions", tokens: "member_magic_tokens" } });

    const hidden = await member.hide({ workspaceId: WS, entityId: "member-1", at: AT, expectedVersion: 1 });
    assert.equal(hidden.ok, true);
    assert.equal(hidden.ok && hidden.version, 2);
    assert.equal(await member.purge({ workspaceId: WS, entityId: "member-1", expectedVersion: 2 }), "purged");
    assert.deepEqual(await Promise.all(["members", "member_sessions", "member_magic_tokens"].map(table => count(kernel, table))), [0, 0, 0]);
  });

  test("a user moves to Trash and purges with its login and sessions, as before the strip", async () => {
    const kernel = make();
    await seed(kernel);
    let n = 0;
    const userKernel = schemaErasedKernel({ store: kernel });
    const user = createUserTrashAdapter({ assertAccountAction: async () => {}, eventValues: outboxEventValues, db: userKernel, purge: new KernelUserPurge({ kernel: userKernel, eventValues: outboxEventValues }), idGen: { next: () => `evt-${++n}` }, clock: { nowIso: () => AT } });

    assert.equal((await user.hide({ workspaceId: WS, entityId: "u-1", at: AT, expectedVersion: null })).ok, true);
    assert.equal(await user.purge({ workspaceId: WS, entityId: "u-1", expectedVersion: null }), "purged");
    assert.deepEqual(await Promise.all(["principals", "identity_users", "sessions"].map(table => count(kernel, table))), [0, 0, 0]);
    assert.equal(await count(kernel, "members"), 1, "a user purge leaves members alone");
  });
});

describe("catalogs against the pre-strip tree (4570fce9d)", () => {
  const without = <T>(record: Record<string, T>, names: string[]) => Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name)));

  test("the transfer catalog loses exactly the six commerce tables and gains the named later columns", () => {
    for (const name of COMMERCE) assert.ok(name in golden.transfer, `pre-strip copied ${name}`);
    const actual = Object.fromEntries(collectTransferTables({ catalog: createCoreTableCatalog({}) }).map(table => [table.name, table.columns.map(column => column.name)]));
    const expected = without(golden.transfer, [...COMMERCE, "members"]);
    for (const [table, additions] of Object.entries(LATER_COLUMNS)) {
      const columns = [...expected[table]];
      for (const addition of additions) {
        const at = addition.before === null ? columns.length : columns.indexOf(addition.before);
        assert.notEqual(at, -1, `${table}: the pre-strip insertion anchor must exist`);
        columns.splice(at, 0, ...Object.keys(addition.classes));
      }
      expected[table] = columns;
    }
    // 0037 (cloud snapshot 2a0c60ac): per-media source metadata follows the source hash.
    const sourceAt = expected.media.indexOf("source_sha256");
    assert.notEqual(sourceAt, -1, "media: the pre-strip source hash anchor must exist");
    expected.media.splice(sourceAt + 1, 0, "source_metadata_json");
    let entries = Object.entries(expected);
    for (const [table, addition] of Object.entries(LATER_TABLES)) {
      if (addition.before === null) continue;
      const at = entries.findIndex(([name]) => name === addition.before);
      assert.notEqual(at, -1, `${table}: the pre-strip insertion anchor must exist`);
      entries = [...entries.slice(0, at), [table, Object.keys(addition.classes)], ...entries.slice(at)];
    }
    // Entries compare in copy order: dropping six leaf tables must not reorder the rest.
    assert.deepEqual(Object.entries(actual), entries);
  });

  test("the manifest classifies every other table's columns as before", () => {
    const actual: Record<string, Record<string, string>> = {};
    for (const { sqlTableName, sqlColumnName, columnClass } of classifyAllCoreColumns()) {
      const growthClass = "growthClass" in columnClass ? columnClass.growthClass : undefined;
      (actual[sqlTableName] ??= {})[sqlColumnName] = growthClass ? `${columnClass.kind}:${growthClass}` : columnClass.kind;
    }
    for (const name of COMMERCE) assert.equal(name in actual, false, name);
    const expected = without(golden.classes, [...COMMERCE, ...VAULT_RETIRED]);
    for (const [table, additions] of Object.entries(LATER_COLUMNS)) {
      for (const addition of additions) expected[table] = { ...expected[table], ...addition.classes };
    }
    expected.media = { ...expected.media, source_metadata_json: "json-text" };
    for (const [table, addition] of Object.entries(LATER_TABLES)) expected[table] = addition.classes;
    for (const [table, classes] of Object.entries(LATER_UNCOPIED_COLUMNS)) expected[table] = { ...expected[table], ...classes };
    expected.external_mcp_servers = without(expected.external_mcp_servers, MCP_SEALED);
    const current = without(actual, ["secrets_vault"]);
    current.external_mcp_servers = without(current.external_mcp_servers, MCP_POINTERS);
    assert.deepEqual(current, expected);
  });
});
