import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { sql } from "kysely";

import { freshPostgresDatabase } from "../../__tests__/postgres-database.js";
import { createPgFixture } from "@jini-ai/db/testing/pg-fixture";

import { openPostgresKernel } from "../../kernel/drivers/postgres.js";
import { collectCoreTables } from "../../migration/manifest.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { CONTENT_MIGRATIONS, migrateChatDatabase, migrateContentDatabase } from "../index.js";
import { runMigrations } from "../runner.js";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

const { dropDatabase } = createPgFixture({
  host: process.env.PGHOST ?? "/tmp",
  user: process.env.PGUSER ?? "la",
  port: process.env.PGPORT,
});

/**
 * @file The runner on REAL Postgres (two independent connections), which PGlite's single
 * connection cannot show: two processes migrating one database at the same moment apply each step
 * exactly once (the advisory lock + ledger re-read), and the frozen baseline applies. Needs the local
 * server (`pg_ctl -D /usr/local/var/postgresql@14 start`); fails, never skips, when it is down.
 */

let first: KyselyKernel<unknown>;
let second: KyselyKernel<unknown>;
let baseline: KyselyKernel<unknown>;

before(() => {
  const url = freshPostgresDatabase("tovu_migrations_pg_fixture");
  first = openPostgresKernel<unknown>({ connectionString: url });
  second = openPostgresKernel<unknown>({ connectionString: url });
  baseline = openPostgresKernel<unknown>({ connectionString: freshPostgresDatabase("tovu_migrations_pg_baseline") });
});

after(async () => {
  await first?.close();
  await second?.close();
  await baseline?.close();
  dropDatabase({ database: "tovu_migrations_pg_fixture" });
  dropDatabase({ database: "tovu_migrations_pg_baseline" });
});

test("two connections migrating at once apply a step exactly once", async () => {
  let runs = 0;
  const slow: MigrationStep<KyselyKernel<unknown>> = {
    id: "0001_slow",
    checksum: "e".repeat(64),
    up: async (kernel) => {
      runs += 1;
      await kernel.execute(sql`CREATE TABLE slow_t (id text PRIMARY KEY)`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    },
  };
  const [a, b] = await Promise.all([runMigrations({ kernel: first, steps: [slow] }), runMigrations({ kernel: second, steps: [slow] })]);
  assert.equal(runs, 1);
  assert.deepEqual([...a.applied, ...b.applied], ["0001_slow"]);
  assert.deepEqual([...a.alreadyApplied, ...b.alreadyApplied], ["0001_slow"]);
});

test("the content history through the current head applies on real Postgres", async () => {
  const report = await migrateContentDatabase({ kernel: baseline });
  // Pinned literally: deriving both sides from CONTENT_MIGRATIONS would let a dropped step pass.
  const head = [
    "0000_legacy_baseline", "0001_post_search", "0002_drop_empty_legacy_chat_tables",
    "0003_coercion_json_as_json", "0004_drop_unused_deployment_tables", "0005_media_createdby",
    "0006_submission_ip_retention", "0007_publish_backstop", "0008_posts_publish_at_featured_media",
    "0009_posts_author", "0010_members_credentials_revoked_at", "0011_archive_legacy_commerce", "0011_drop_empty_core_commerce_tables", "0012_secrets_vault",
    "0013_unify_vault_credentials", "0014_media_library", "0015_document_blob_ownership",
    "0016_publish_destination_history", "0017_publish_history_kind", "0018_form_submission_remote_receipts",
    "0019_form_delivery_plans", "0020_vault_api_connection_kind", "0021_site_consent_revisions",
    "0022_workspace_mcp_cascade", "0023_mail_ledgers", "0024_domain_bindings", "0025_mail_feedback_processed", "0026_domain_binding_version",
    "0027_search_index", "0028_search_index_retired", "0029_mail_activity_indexes",
    "0030_mail_suppression_admin", "0031_mail_activity_retention", "0032_member_signup_email",
    "0033_mail_activity_message", "0034_member_auth", "0035_member_external_identities",
    "0036_publish_history_config_jsonb", "0037_media_source_metadata", "0038_newsletter_sending_index", "0039_owner_recovery_codes", "0040_owner_mfa", "0041_owner_passkeys",
    "0042_optimistic_concurrency_versions", "0043_webhook_subscription_creator_kind", "0044_agent_pause_creator_kind",
    "0045_media_captions", "0046_media_description", "0047_change_set_actor_kind", "0048_blob_gc_journal", "0050_ledger_actor_kind", "0051_postgres_bigint_counters", "0052_mail_send_ledger_error_message", "0052_personal_execution_providers",
    "0053_personal_byok_harness",
  ];
  assert.deepEqual(report.applied, head);
  assert.deepEqual(CONTENT_MIGRATIONS.map(step => step.id), head);
  const [busyIndex] = await baseline.query<{ indexdef: string }>(sql`SELECT indexdef FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname = 'idx_newsletter_campaigns_status'`);
  assert.match(busyIndex!.indexdef, /ON .*newsletter_campaigns USING btree \(workspace_id, status\)/);
  const [{ n }] = await baseline.query<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND left(table_name, 14) <> '_vault_backup_'`
  );
  const nonCoreTables = [
    "post_search_document", "tovu_migrations", "site_consent_revisions", "site_consent_heads",
    "mail_send_ledger", "mail_suppression", "mail_feedback_inbox", "mail_capture",
    "mail_activity_attempts", "mail_suppression_removals", "domain_binding", "search_index_state",
    "search_index_watermarks", "search_index_targets", "search_index_retired",
  ];
  assert.equal(n, collectCoreTables().length + nonCoreTables.length, "declared content tables plus search document, ledger and TS-only tables; 0035's member_external_identities is already core");
  assert.equal(n, 99, "99 tables through 0053_personal_byok_harness: an accidental drop or addition must change this pin");
  assert.deepEqual(await baseline.query(sql`SELECT udt_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'publish_history' AND column_name = 'config_fields_json'`), [{ udt_name: "jsonb" }]);
  const [{ cfg }] = await baseline.query<{ cfg: number }>(sql`SELECT count(*)::int AS cfg FROM pg_ts_config WHERE cfgname = 'tovu_search'`);
  assert.equal(cfg, 1);
  assert.deepEqual((await migrateContentDatabase({ kernel: baseline })).applied, [], "a rerun applies nothing");
});

test("the chat history lands in ai_chat with its own ledger there; public gets no chat table", async () => {
  const report = await migrateChatDatabase({ kernel: baseline });
  assert.deepEqual(report.applied, ["0000_chat_baseline", "0001_sqlite_chat_tables", "0002_durable_run_attempts", "0003_active_run_index", "0004_chat_pinned", "0049_scrub_assistant_chat_titles"]);
  const [busyIndex] = await baseline.query<{ indexdef: string }>(sql`SELECT indexdef FROM pg_indexes
    WHERE schemaname = 'ai_chat' AND indexname = 'idx_ai_chat_messages_active'`);
  assert.match(busyIndex!.indexdef, /ON ai_chat.ai_chat_messages USING btree \(role, run_status, id\) WHERE/);
  assert.match(busyIndex!.indexdef, /'queued'.*'running'/);
  const rows = await baseline.query<{ schema: string; name: string }>(
    sql`SELECT table_schema AS schema, table_name AS name FROM information_schema.tables
        WHERE table_name IN ('ai_chats', 'ai_chat_messages', 'assistant_agent_sessions', 'assistant_conversation_tool_approvals', 'assistant_run_attempts', 'tovu_chat_migrations')
        ORDER BY table_name`
  );
  assert.deepEqual(rows, [
    { schema: "ai_chat", name: "ai_chat_messages" },
    { schema: "ai_chat", name: "ai_chats" },
    { schema: "ai_chat", name: "assistant_agent_sessions" },
    { schema: "ai_chat", name: "assistant_conversation_tool_approvals" },
    { schema: "ai_chat", name: "assistant_run_attempts" },
    { schema: "ai_chat", name: "tovu_chat_migrations" },
  ]);
  const contentSteps = await baseline.query<{ id: string }>(sql`SELECT id FROM tovu_migrations ORDER BY id`);
  assert.deepEqual(contentSteps.map(({ id }) => id), CONTENT_MIGRATIONS.map(({ id }) => id).sort(), "the content ledger holds exactly the current content steps, without chat steps");
  assert.deepEqual((await migrateChatDatabase({ kernel: baseline })).applied, [], "a rerun applies nothing");
});
