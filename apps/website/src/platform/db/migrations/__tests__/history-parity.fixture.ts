import assert from "node:assert/strict";
import { sql } from "kysely";

import type { KyselyKernel } from "@jini-ai/db/kernel";
import { MIGRATION_CHECKSUMS } from "../checksums.js";
import { CHAT_MIGRATIONS, CONTENT_MIGRATIONS, migrateChatDatabase, migrateContentDatabase } from "../index.js";

// Literal acceptance history: deriving this from the registry would let an accidentally removed step pass.
const CONTENT_IDS = [
  "0000_legacy_baseline", "0001_post_search", "0002_drop_empty_legacy_chat_tables",
  "0003_coercion_json_as_json", "0004_drop_unused_deployment_tables", "0005_media_createdby",
  "0006_submission_ip_retention", "0007_publish_backstop", "0008_posts_publish_at_featured_media",
  "0009_posts_author", "0010_members_credentials_revoked_at", "0011_archive_legacy_commerce",
  "0011_drop_empty_core_commerce_tables", "0012_secrets_vault", "0013_unify_vault_credentials",
  "0014_media_library", "0015_document_blob_ownership", "0016_publish_destination_history",
  "0017_publish_history_kind", "0018_form_submission_remote_receipts", "0019_form_delivery_plans",
  "0020_vault_api_connection_kind", "0021_site_consent_revisions", "0022_workspace_mcp_cascade",
  "0023_mail_ledgers", "0024_domain_bindings", "0025_mail_feedback_processed", "0026_domain_binding_version",
  "0027_search_index", "0028_search_index_retired", "0029_mail_activity_indexes", "0030_mail_suppression_admin",
  "0031_mail_activity_retention", "0032_member_signup_email", "0033_mail_activity_message", "0034_member_auth",
  "0035_member_external_identities", "0036_publish_history_config_jsonb", "0037_media_source_metadata",
  "0038_newsletter_sending_index", "0039_owner_recovery_codes", "0040_owner_mfa", "0041_owner_passkeys",
  "0042_optimistic_concurrency_versions", "0043_webhook_subscription_creator_kind", "0044_agent_pause_creator_kind",
  "0045_media_captions", "0046_media_description", "0047_change_set_actor_kind", "0048_blob_gc_journal",
  "0050_ledger_actor_kind", "0051_postgres_bigint_counters",
] as const;

const CHAT_IDS = [
  "0000_chat_baseline", "0001_sqlite_chat_tables", "0002_durable_run_attempts",
  "0003_active_run_index", "0004_chat_pinned", "0049_scrub_assistant_chat_titles",
] as const;

interface AppliedRow { id: string; checksum: string; applied_at: string }

/** Identical checks on all three engines, including the persisted bytes rather than just runner reports. */
export async function assertCurrentHistory(
  { kernel, history }: { kernel: KyselyKernel<unknown>; history: "content" | "chat" }, _optional = {},
): Promise<void> {
  const chat = history === "chat";
  const ids = chat ? CHAT_IDS : CONTENT_IDS;
  const migrations = chat ? CHAT_MIGRATIONS : CONTENT_MIGRATIONS;
  const migrate = chat ? migrateChatDatabase : migrateContentDatabase;
  const ledger = chat ? `${kernel.dialect === "postgres" ? "ai_chat." : ""}tovu_chat_migrations` : "tovu_migrations";
  assert.deepEqual(migrations.map(step => step.id), ids, `${history} registry must retain the literal history`);
  const first = await migrate({ kernel });
  assert.deepEqual(first.applied, ids);
  assert.deepEqual(first.alreadyApplied, []);
  const read = () => kernel.query<AppliedRow>(sql`SELECT id, checksum, applied_at FROM ${sql.table(ledger)} ORDER BY id`);
  const rows = await read();
  assert.deepEqual(rows.map(({ id, checksum }) => ({ id, checksum })),
    ids.map(id => ({ id, checksum: MIGRATION_CHECKSUMS[`${chat ? "chat/" : ""}${id}`] })));
  for (const row of rows) assert.match(row.applied_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, row.id);
  const again = await migrate({ kernel });
  assert.deepEqual(again.applied, [], "reruns must not reapply DDL or data migrations");
  assert.deepEqual(again.alreadyApplied, ids);
  assert.deepEqual(await read(), rows, "reruns must preserve every checksum and applied timestamp");
}
