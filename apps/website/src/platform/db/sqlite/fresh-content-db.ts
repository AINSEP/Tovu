import { AGENT_PAUSE_CREATOR_KIND_STATEMENTS } from '../migrations/0044_agent_pause_creator_kind.js';
import { MEDIA_CAPTIONS_STATEMENTS } from '../migrations/0045_media_captions.js';
import { MEDIA_DESCRIPTION_STATEMENTS } from '../migrations/0046_media_description.js';
import { CHANGE_SET_ACTOR_KIND_STATEMENTS } from '../migrations/0047_change_set_actor_kind.js';
import { BLOB_GC_JOURNAL_STATEMENTS } from '../migrations/0048_blob_gc_journal.js';
import { LEDGER_ACTOR_KIND_STATEMENTS } from '../migrations/0050_ledger_actor_kind.js';
import { WEBHOOK_SUBSCRIPTION_CREATOR_KIND_STATEMENTS } from '../migrations/0043_webhook_subscription_creator_kind.js';
import { OPTIMISTIC_CONCURRENCY_VERSIONS_STATEMENTS } from '../migrations/0042_optimistic_concurrency_versions.js';
import { OWNER_PASSKEYS_SQL } from '../migrations/0041_owner_passkeys.js';
import { OWNER_MFA_SQL } from '../migrations/0040_owner_mfa.js';
import { OWNER_RECOVERY_CODES_SQL } from '../migrations/0039_owner_recovery_codes.js';
import { MEMBER_EXTERNAL_IDENTITIES_STATEMENTS } from "../migrations/0035_member_external_identities.js";
import { NEWSLETTER_SENDING_INDEX_SQL } from "../migrations/0038_newsletter_sending_index.js";
import { memberAuthStatements } from "../migrations/0034_member_auth.js";
import { MAIL_ACTIVITY_MESSAGE_SQL } from "../migrations/0033_mail_activity_message.js";
import { MEMBER_SIGNUP_EMAIL_SQL } from "../migrations/0032_member_signup_email.js";
import { SITE_CONSENT_REVISION_STATEMENTS } from '../migrations/0021_site_consent_revisions.js';
import { WORKSPACE_MCP_CASCADE_SQLITE } from "../migrations/0022_workspace_mcp_cascade.js";
import { MAIL_LEDGERS_STATEMENTS } from "../migrations/0023_mail_ledgers.js";
import { DOMAIN_BINDINGS_STATEMENTS } from "../migrations/0024_domain_bindings.js";
import { MAIL_FEEDBACK_PROCESSED_STATEMENTS } from "../migrations/0025_mail_feedback_processed.js";
import { DOMAIN_BINDING_VERSION_STATEMENTS } from "../migrations/0026_domain_binding_version.js";
import { SEARCH_INDEX_STATEMENTS } from "../migrations/0027_search_index.js";
import { SEARCH_INDEX_RETIRED_STATEMENTS } from "../migrations/0028_search_index_retired.js";
import { MAIL_ACTIVITY_INDEXES_STATEMENTS } from "../migrations/0029_mail_activity_indexes.js";
import { MAIL_ACTIVITY_RETENTION_STATEMENTS } from "../migrations/0031_mail_activity_retention.js";
import { MAIL_SUPPRESSION_ADMIN_STATEMENTS } from "../migrations/0030_mail_suppression_admin.js";
import { documentBlobOwnershipStatements } from "../migrations/0015_document_blob_ownership.js";
import { MEDIA_LIBRARY_STATEMENTS } from "../migrations/0014_media_library.js";
import { FORM_SUBMISSION_REMOTE_RECEIPTS_STATEMENTS } from "../migrations/0018_form_submission_remote_receipts.js";
import { FORM_DELIVERY_PLANS_STATEMENTS } from "../migrations/0019_form_delivery_plans.js";
import { CONTENT_MIGRATIONS } from "../migrations/index.js";
import { type MigrationStep } from "@jini-ai/core/contracts/storage";
import { POSTS_AUTHOR_SQLITE_STATEMENTS } from "../migrations/0009_posts_author.js";
import { MEMBERS_CREDENTIALS_REVOKED_AT_SQL } from "../migrations/0010_members_credentials_revoked_at.js";
import { CORE_COMMERCE_TABLES_IN_DROP_ORDER } from "../migrations/0011_drop_empty_core_commerce_tables.js";
import { secretsVaultStatements, MCP_VAULT_SQLITE_STATEMENTS } from "../migrations/0012_secrets_vault.js";
import { widenedVaultTableDdl } from "../migrations/0020_vault_api_connection_kind.js";
import { readFrozenChain } from "../migrations/legacy-sqlite.js";
import { sqliteClientOf, type NativeSqliteDatabase } from "../kernel/drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";

/**
 * @file Synchronous construction of a BRAND-NEW Tovu content database at head.
 *
 * Site upgrades still use migrateSqliteContentFile and its backups, history validation and
 * per-step transactions. This constructor only operates on a database with no application
 * tables, under BEGIN IMMEDIATE; it cannot adopt or upgrade an existing site's schema.
 *
 * openContentDb's callers need its synchronous return, including commerce's Drizzle adapters.
 * The frozen baseline alone stopped matching schema.sqlite.ts when TS steps added columns.
 * Keep these fresh-only operations checked against the real TS runner by
 * __tests__/integration/content-db-fresh.integration.test.ts. A new step must be handled here
 * explicitly before any fresh schema is written. Do not extend the frozen Drizzle chain.
 *
 * Raw SQLite by necessity, so this file is in the no-raw-SQLite ratchet's baseline
 * (`kernel/__tests__/raw-sqlite-baseline.json`) rather than on the storage kernel: openContentDb's
 * contract is a synchronous return, and every kernel call is async, so it drives better-sqlite3
 * directly (prepare/get/all, a sync `.immediate()` transaction, `sqlite_schema`). Its json_* calls
 * are the fresh-only copy of 0003's SQLite branch. It is not a driver and cannot move under
 * `kernel/drivers/`: it depends on the content migration list, which the kernel must not. A new
 * fresh-only step that adds raw SQLite raises this file's baseline counts in the same commit.
 */
export function bootstrapFreshContentDb(
  { db }: { db: { $client: NativeSqliteDatabase } },
  // Injectable for the drift guard's own test; production always uses the real step list.
  { migrations = CONTENT_MIGRATIONS }: { migrations?: readonly MigrationStep<KyselyKernel<unknown>>[] } = {},
): boolean {
  const client = sqliteClientOf({ source: db });
  const hasTables = () => client.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' LIMIT 1").get() !== undefined;
  if (hasTables()) return false;

  // These are Tovu's fresh-schema operations, not a second existing-database migrator.
  // Use the real history's IDs/checksums so the ordinary site runner sees head on first boot.
  const operations: Readonly<Record<string, () => void>> = {
    ...freshBaselineOperations(client),
    ...freshSubmissionOperations(client),
    ...freshVaultOperations(client),
    ...freshContentOperations(client),
    ...freshSiteOperations(client),
    // owner decision 2026-11-30: 0051 widens Postgres only; record it without changing SQLite DDL.
    "0051_postgres_bigint_counters": () => {},
  };
  if (migrations.length !== Object.keys(operations).length ||
      migrations.some(step => !Object.hasOwn(operations, step.id))) {
    throw new Error("fresh content bootstrap is behind CONTENT_MIGRATIONS; update its fresh-only operations and schema parity guard");
  }

  return client.transaction(() => {
    // Another process may have built this file while we were waiting for its write lock.
    if (hasTables()) return false;
    // Ledger and schema commit together. A failure leaves an empty database that can be retried.
    client.exec("CREATE TABLE tovu_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const record = client.prepare("INSERT INTO tovu_migrations (id, checksum, applied_at) VALUES (?, ?, ?)");
    for (const step of migrations) {
      const operation = operations[step.id];
      if (!operation) throw new Error(`fresh content bootstrap has no operation for ${step.id}`);
      operation();
      record.run(step.id, step.checksum, new Date().toISOString());
    }
    return true;
  }).immediate();
}

function freshBaselineOperations(client: ReturnType<typeof sqliteClientOf>): Readonly<Record<string, () => void>> {
  return {
    "0000_legacy_baseline": () => {
      client.exec("CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)");
      const record = client.prepare('INSERT INTO __drizzle_migrations ("hash", "created_at") VALUES (?, ?)');
      for (const entry of readFrozenChain({})) {
        for (const statement of entry.statements) client.exec(statement);
        record.run(entry.hash, entry.when);
      }
    },
    "0001_post_search": () => {}, // SQLite FTS is already in the frozen baseline.
    "0002_drop_empty_legacy_chat_tables": () => {
      for (const table of ["ai_chats", "ai_chat_messages", "assistant_agent_sessions"]) {
        // The baseline creates no chat rows; any future seed must go through normal site boot.
        client.exec(`DROP TABLE "${table}"`);
      }
    },
    "0003_coercion_json_as_json": () => {
      client.exec("UPDATE setting_definitions SET coercion_json = json_quote(coercion_json) WHERE coercion_json IS NOT NULL AND json_valid(coercion_json) = 0");
    },
    "0004_drop_unused_deployment_tables": () => {
      for (const table of ["deployment_run_events", "deployment_runs", "deployment_targets", "releases", "deployment_environments"]) {
        client.exec(`DROP TABLE IF EXISTS "${table}"`);
      }
    },
    "0005_media_createdby": () => {
      client.exec("ALTER TABLE media ADD COLUMN created_by text");
    }
  };
}

function freshSubmissionOperations(client: ReturnType<typeof sqliteClientOf>): Readonly<Record<string, () => void>> {
  return {
    "0006_submission_ip_retention": () => {
      // SQLite rebuilds this table to relax NOT NULL. Preserve all baseline indexes/triggers;
      // this is a fresh table, so no existing site data or external plugin objects are present.
      const objects = client.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name = 'form_submissions' AND type IN ('index', 'trigger') AND sql IS NOT NULL")
        .all() as Array<{ sql: string }>;
      client.exec(`CREATE TABLE form_submissions_ip_retention_new (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL,
        form_definition_id TEXT NOT NULL REFERENCES form_definitions(id) ON DELETE RESTRICT,
        data_json TEXT NOT NULL,
        source_ip TEXT,
        submitted_at TEXT NOT NULL,
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1
      )`);
      client.exec(`INSERT INTO form_submissions_ip_retention_new
        (id, workspace_id, form_definition_id, data_json, source_ip, submitted_at, deleted_at, version)
        SELECT id, workspace_id, form_definition_id, data_json, source_ip, submitted_at, deleted_at, version
        FROM form_submissions`);
      client.exec("DROP TABLE form_submissions");
      client.exec("ALTER TABLE form_submissions_ip_retention_new RENAME TO form_submissions");
      for (const object of objects) client.exec(object.sql);
      client.exec("CREATE INDEX IF NOT EXISTS idx_form_submissions_ip_retention ON form_submissions(submitted_at, id) WHERE source_ip IS NOT NULL");
    },
    "0007_publish_backstop": () => {
      // Exact SQLite DDL from 0007. Sharing it would edit the checksum-covered step source;
      // keep that immutable and guard this fresh-only copy against the real TS runner.
      client.exec(`CREATE TABLE publish_backstop_log (
    id text PRIMARY KEY NOT NULL, workspace_id text NOT NULL,
    direction text NOT NULL CONSTRAINT publish_backstop_log_direction_check CHECK(direction IN ('source','destination')),
    actor_id text NOT NULL, destination text NOT NULL, reason text NOT NULL,
    at text NOT NULL, items_json text NOT NULL, gap_labels_json text NOT NULL,
    result text NOT NULL, run_id text, details_json text NOT NULL, inverses_json text NOT NULL
  )`);
      client.exec(`CREATE INDEX publish_backstop_log_workspace_at ON publish_backstop_log(workspace_id, at)`);
      client.exec(`CREATE INDEX publish_backstop_log_run ON publish_backstop_log(workspace_id, run_id)`);
    },
    "0008_posts_publish_at_featured_media": () => {
      client.exec("ALTER TABLE posts ADD COLUMN publish_at text");
      client.exec("ALTER TABLE posts ADD COLUMN featured_media_id text");
    },
    "0009_posts_author": () => {
      for (const statement of POSTS_AUTHOR_SQLITE_STATEMENTS) client.exec(statement);
    }
  };
}

function freshVaultOperations(client: ReturnType<typeof sqliteClientOf>): Readonly<Record<string, () => void>> {
  return {
    "0010_members_credentials_revoked_at": () => client.exec(MEMBERS_CREDENTIALS_REVOKED_AT_SQL),
    "0011_archive_legacy_commerce": () => {}, // Fresh baseline has no commerce rows to preserve.
    "0011_drop_empty_core_commerce_tables": () => {
      // Fresh-only: the frozen chain seeds no commerce rows; upgrades use 0011's count guard.
      for (const table of CORE_COMMERCE_TABLES_IN_DROP_ORDER) client.exec(`DROP TABLE IF EXISTS "${table}"`);
    },
    "0012_secrets_vault": () => {
      // The frozen chain seeds no credentials. Share 0012's final DDL; upgrades alone copy data.
      for (const statement of secretsVaultStatements({ dialect: "sqlite" })) client.exec(statement);
      client.exec("ALTER TABLE external_mcp_servers ADD COLUMN env_secret_id text");
      client.exec("ALTER TABLE external_mcp_servers ADD COLUMN oauth_secret_id text");
      for (const statement of MCP_VAULT_SQLITE_STATEMENTS) client.exec(statement);
      for (const table of ["site_assistant_credentials", "admin_execution_credentials", "media_provider_credentials",
        "custom_credential_sets", "publish_content_peers", "database_transfer_destinations",
        "vendor_credential_sets", "source_control_credential_sets", "publish_credential_sets", "oauth_pending_authorizations"]) {
        client.exec(`DROP TABLE "${table}"`);
      }
    },
    "0013_unify_vault_credentials": () => {
      // Data-only conversion: the fresh chain seeds no credential rows and needs no new DDL.
    },
    "0014_media_library": () => {
      // Share fixed DDL with the new TS step; this fresh constructor never upgrades a live site.
      for (const statement of MEDIA_LIBRARY_STATEMENTS) client.exec(statement);
    },
    "0015_document_blob_ownership": () => {
      for (const statement of documentBlobOwnershipStatements({ dialect: "sqlite" })) client.exec(statement);
    },
    "0016_publish_destination_history": () => {
      // Fresh-only copies: the applied migration sources are frozen; parity guards their DDL.
      client.exec("ALTER TABLE publish_history ADD COLUMN credential_id text");
      client.exec("ALTER TABLE publish_history ADD COLUMN config_fields_json text");
    },
    "0017_publish_history_kind": () => {
      client.exec("ALTER TABLE publish_history ADD COLUMN kind text DEFAULT 'static'");
    },
    "0021_site_consent_revisions": () => {
      for (const statement of SITE_CONSENT_REVISION_STATEMENTS) client.exec(statement);
    },
    "0022_workspace_mcp_cascade": () => client.exec(WORKSPACE_MCP_CASCADE_SQLITE),
    "0023_mail_ledgers": () => {
      for (const statement of MAIL_LEDGERS_STATEMENTS) client.exec(statement);
    }
  };
}

function freshContentOperations(client: ReturnType<typeof sqliteClientOf>): Readonly<Record<string, () => void>> {
  return {
    "0024_domain_bindings": () => {
      for (const statement of DOMAIN_BINDINGS_STATEMENTS) client.exec(statement);
    },
    "0025_mail_feedback_processed": () => {
      for (const statement of MAIL_FEEDBACK_PROCESSED_STATEMENTS) client.exec(statement);
    },
    "0026_domain_binding_version": () => {
      for (const statement of DOMAIN_BINDING_VERSION_STATEMENTS) client.exec(statement);
    },
    "0027_search_index": () => {
      for (const statement of SEARCH_INDEX_STATEMENTS) client.exec(statement);
    },
    "0028_search_index_retired": () => {
      for (const statement of SEARCH_INDEX_RETIRED_STATEMENTS) client.exec(statement);
    },
    "0029_mail_activity_indexes": () => {
      for (const statement of MAIL_ACTIVITY_INDEXES_STATEMENTS) client.exec(statement);
    },
    "0031_mail_activity_retention": () => {
      for (const statement of MAIL_ACTIVITY_RETENTION_STATEMENTS) client.exec(statement);
    },
    "0030_mail_suppression_admin": () => {
      for (const statement of MAIL_SUPPRESSION_ADMIN_STATEMENTS) client.exec(statement);
    },
    "0032_member_signup_email": () => client.exec(MEMBER_SIGNUP_EMAIL_SQL),
    "0033_mail_activity_message": () => client.exec(MAIL_ACTIVITY_MESSAGE_SQL),
    "0034_member_auth": () => {
      for (const statement of memberAuthStatements({ dialect: "sqlite" })) client.exec(statement);
    },
    "0035_member_external_identities": () => {
      for (const statement of MEMBER_EXTERNAL_IDENTITIES_STATEMENTS) client.exec(statement);
    },
    "0036_publish_history_config_jsonb": () => {}, // Postgres-only conversion; SQLite retains 0016's text column.
    "0037_media_source_metadata": () => client.exec("ALTER TABLE media ADD COLUMN \"source_metadata_json\" text"),
    "0038_newsletter_sending_index": () => client.exec(NEWSLETTER_SENDING_INDEX_SQL),
    "0039_owner_recovery_codes": () => client.exec(OWNER_RECOVERY_CODES_SQL),
    "0040_owner_mfa": () => { for (const statement of OWNER_MFA_SQL) client.exec(statement); },
    "0041_owner_passkeys": () => { for (const statement of OWNER_PASSKEYS_SQL) client.exec(statement); }
  };
}

function freshSiteOperations(client: ReturnType<typeof sqliteClientOf>): Readonly<Record<string, () => void>> {
  return {
    "0042_optimistic_concurrency_versions": () => {
      for (const statement of OPTIMISTIC_CONCURRENCY_VERSIONS_STATEMENTS) client.exec(statement);
    },
    "0043_webhook_subscription_creator_kind": () => {
      for (const statement of WEBHOOK_SUBSCRIPTION_CREATOR_KIND_STATEMENTS) client.exec(statement);
    },
    "0044_agent_pause_creator_kind": () => {
      for (const statement of AGENT_PAUSE_CREATOR_KIND_STATEMENTS) client.exec(statement);
    },
    "0045_media_captions": () => {
      for (const statement of MEDIA_CAPTIONS_STATEMENTS) client.exec(statement);
    },
    "0046_media_description": () => {
      for (const statement of MEDIA_DESCRIPTION_STATEMENTS) client.exec(statement);
    },
    "0047_change_set_actor_kind": () => {
      for (const statement of CHANGE_SET_ACTOR_KIND_STATEMENTS) client.exec(statement);
    },
    "0048_blob_gc_journal": () => {
      for (const statement of BLOB_GC_JOURNAL_STATEMENTS) client.exec(statement);
    },
    "0050_ledger_actor_kind": () => {
      for (const statement of LEDGER_ACTOR_KIND_STATEMENTS) client.exec(statement);
    },
    "0018_form_submission_remote_receipts": () => {
      for (const statement of FORM_SUBMISSION_REMOTE_RECEIPTS_STATEMENTS) client.exec(statement);
    },
    "0019_form_delivery_plans": () => {
      for (const statement of FORM_DELIVERY_PLANS_STATEMENTS) client.exec(statement);
    },
    "0020_vault_api_connection_kind": () => {
      // Fresh-only: no vault or MCP rows exist yet, so 0020's pointer parking and row copy are skipped.
      // The same rebuild and legacy rename keep the stored CREATE text, indexes and trigger at parity.
      const table = client.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'secrets_vault'").get() as { sql: string };
      const objects = client.prepare("SELECT sql FROM sqlite_schema WHERE type IN ('index', 'trigger') AND tbl_name = 'secrets_vault' AND sql IS NOT NULL")
        .all() as Array<{ sql: string }>;
      client.exec(widenedVaultTableDdl({ original: table.sql }));
      client.exec("DROP TABLE secrets_vault");
      client.exec("PRAGMA legacy_alter_table = ON");
      try {
        client.exec("ALTER TABLE secrets_vault_0020 RENAME TO secrets_vault");
      } finally {
        client.exec("PRAGMA legacy_alter_table = OFF");
      }
      for (const object of objects) client.exec(object.sql);
    }
  };
}

