import { personalByokHarness } from "./0053_personal_byok_harness.js";
import { agentPauseCreatorKind } from './0044_agent_pause_creator_kind.js';
import { mediaCaptions } from './0045_media_captions.js';
import { mediaDescription } from './0046_media_description.js';
import { changeSetActorKind } from './0047_change_set_actor_kind.js';
import { blobGcJournal } from './0048_blob_gc_journal.js';
import { ledgerActorKind } from './0050_ledger_actor_kind.js';
import { personalExecutionProviders } from './0052_personal_execution_providers.js';
import { postgresBigintCounters } from './0051_postgres_bigint_counters.js';
import { mailSendLedgerErrorMessage } from './0052_mail_send_ledger_error_message.js';
import { webhookSubscriptionCreatorKind } from './0043_webhook_subscription_creator_kind.js';
import { optimisticConcurrencyVersions } from './0042_optimistic_concurrency_versions.js';
import { ownerPasskeys } from './0041_owner_passkeys.js';
import { ownerMfa } from './0040_owner_mfa.js';
import { ownerRecoveryCodes } from './0039_owner_recovery_codes.js';
import { commerceCatalog } from "./commerce/0000_catalog.js";
import { newsletterSendingIndex } from "./0038_newsletter_sending_index.js";
import { mediaSourceMetadata } from './0037_media_source_metadata.js';
import { publishHistoryConfigJsonb } from "./0036_publish_history_config_jsonb.js";
import { memberExternalIdentities } from "./0035_member_external_identities.js";
import { memberAuth } from "./0034_member_auth.js";
import { mailActivityMessage } from "./0033_mail_activity_message.js";
import { memberSignupEmail } from "./0032_member_signup_email.js";
import { siteConsentRevisions } from './0021_site_consent_revisions.js';
import { workspaceMcpCascade } from "./0022_workspace_mcp_cascade.js";
import { mailLedgers } from "./0023_mail_ledgers.js";
import { domainBindings } from "./0024_domain_bindings.js";
import { mailFeedbackProcessed } from "./0025_mail_feedback_processed.js";
import { domainBindingVersion } from "./0026_domain_binding_version.js";
import { searchIndex } from "./0027_search_index.js";
import { searchIndexRetired } from "./0028_search_index_retired.js";
import { mailActivityIndexes } from "./0029_mail_activity_indexes.js";
import { mailActivityRetention } from "./0031_mail_activity_retention.js";
import { mailSuppressionAdmin } from "./0030_mail_suppression_admin.js";
import { publishHistoryKind } from "./0017_publish_history_kind.js";
import { formSubmissionRemoteReceipts } from "./0018_form_submission_remote_receipts.js";
import { formDeliveryPlans } from "./0019_form_delivery_plans.js";
import { vaultApiConnectionKind } from "./0020_vault_api_connection_kind.js";
import { AI_CHAT_SCHEMA } from "../chat-kernel.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { legacyBaseline } from "./0000_legacy_baseline.js";
import { postSearch } from "./0001_post_search.js";
import { dropEmptyLegacyChatTables } from "./0002_drop_empty_legacy_chat_tables.js";
import { coercionJsonAsJson } from "./0003_coercion_json_as_json.js";
import { dropUnusedDeploymentTables } from "./0004_drop_unused_deployment_tables.js";
import { chatBaseline } from "./chat/0000_chat_baseline.js";
import { sqliteChatTables } from "./chat/0001_sqlite_chat_tables.js";
import { chatPinned } from "./chat/0004_chat_pinned.js";
import { activeRunIndex } from "./chat/0003_active_run_index.js";
import { scrubAssistantChatTitles } from "./chat/0049_scrub_assistant_chat_titles.js";
import { durableRunAttempts } from "./chat/0002_durable_run_attempts.js";
import { siteKeyAttachments } from "./project/0002_site_key_attachments.js";
import { projectVault } from "./project/0000_project_vault.js";
import { projectCredentialKinds } from "./project/0001_project_credential_kinds.js";
import { mediaCreatedBy } from "./0005_media_createdby.js";
import { submissionIpRetentionMigration } from "./0006_submission_ip_retention.js";
import { publishBackstop } from "./0007_publish_backstop.js";
import { postsPublishAtFeaturedMedia } from "./0008_posts_publish_at_featured_media.js";
import { postsAuthor } from "./0009_posts_author.js";
import { membersCredentialsRevokedAt } from "./0010_members_credentials_revoked_at.js";
import { archiveLegacyCommerce } from "./0011_archive_legacy_commerce.js";
import { dropEmptyCoreCommerceTables } from "./0011_drop_empty_core_commerce_tables.js";
import { secretsVault } from "./0012_secrets_vault.js";
import { unifyVaultCredentials } from "./0013_unify_vault_credentials.js";
import { mediaLibrary } from "./0014_media_library.js";
import { documentBlobOwnership } from "./0015_document_blob_ownership.js";
import { publishDestinationHistory } from "./0016_publish_destination_history.js";
import { MIGRATION_CHECKSUMS } from "./checksums.js";
import { LEDGER_TABLE, type MigrationReport, runMigrations } from "./runner.js";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

/**
 * @file The content database's migration history (ADR-066), in order. Add a step as
 * `NNNN_name.ts` exporting a factory taking its pinned checksum, append it here, and pin its
 * checksum with `UPDATE_MIGRATION_CHECKSUMS=1` + `__tests__/checksums.test.ts` (new ids only).
 *
 * The AI chat tables have their own history ({@link CHAT_MIGRATIONS}, files under `chat/`, pinned
 * as `chat/NNNN_name`) and its own ledger. On Postgres/PGlite they live in the `ai_chat` schema of
 * the content database, ledger included (ADR-067); on SQLite in the site's `chat.db` file.
 */

export const CHAT_LEDGER_TABLE = "tovu_chat_migrations";
export const COMMERCE_LEDGER_TABLE = "tovu_commerce_migrations";

function pinned(id: string): string {
  const checksum = MIGRATION_CHECKSUMS[id];
  if (checksum === undefined) throw new Error(`migration ${id} has no pinned checksum in checksums.ts`);
  return checksum;
}

export const CONTENT_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  legacyBaseline(pinned("0000_legacy_baseline")),
  postSearch(pinned("0001_post_search")),
  dropEmptyLegacyChatTables(pinned("0002_drop_empty_legacy_chat_tables")),
  coercionJsonAsJson(pinned("0003_coercion_json_as_json")),
  dropUnusedDeploymentTables({ checksum: pinned("0004_drop_unused_deployment_tables") }),
  mediaCreatedBy({ checksum: pinned("0005_media_createdby") }),
  submissionIpRetentionMigration({ checksum: pinned("0006_submission_ip_retention") }),
  publishBackstop({ checksum: pinned("0007_publish_backstop") }),
  postsPublishAtFeaturedMedia({ checksum: pinned("0008_posts_publish_at_featured_media") }),
  postsAuthor({ checksum: pinned("0009_posts_author") }),
  membersCredentialsRevokedAt({ checksum: pinned("0010_members_credentials_revoked_at") }),
  archiveLegacyCommerce({ checksum: pinned("0011_archive_legacy_commerce") }),
  dropEmptyCoreCommerceTables({ checksum: pinned("0011_drop_empty_core_commerce_tables") }),
  secretsVault({ checksum: pinned("0012_secrets_vault") }),
  unifyVaultCredentials({ checksum: pinned("0013_unify_vault_credentials") }),
  mediaLibrary({ checksum: pinned("0014_media_library") }),
  documentBlobOwnership({ checksum: pinned("0015_document_blob_ownership") }),
  publishDestinationHistory({ checksum: pinned("0016_publish_destination_history") }),
  publishHistoryKind({ checksum: pinned("0017_publish_history_kind") }),
  formSubmissionRemoteReceipts({ checksum: pinned("0018_form_submission_remote_receipts") }),
  formDeliveryPlans({ checksum: pinned("0019_form_delivery_plans") }),
  vaultApiConnectionKind({ checksum: pinned("0020_vault_api_connection_kind") }),
  siteConsentRevisions({ checksum: pinned("0021_site_consent_revisions") }),
  workspaceMcpCascade({ checksum: pinned("0022_workspace_mcp_cascade") }),
  mailLedgers({ checksum: pinned("0023_mail_ledgers") }),
  domainBindings({ checksum: pinned("0024_domain_bindings") }),
  mailFeedbackProcessed({ checksum: pinned("0025_mail_feedback_processed") }),
  domainBindingVersion({ checksum: pinned("0026_domain_binding_version") }),
  searchIndex({ checksum: pinned("0027_search_index") }),
  searchIndexRetired({ checksum: pinned("0028_search_index_retired") }),
  mailActivityIndexes({ checksum: pinned("0029_mail_activity_indexes") }),
  mailSuppressionAdmin({ checksum: pinned("0030_mail_suppression_admin") }),
  mailActivityRetention({ checksum: pinned("0031_mail_activity_retention") }),
  memberSignupEmail({ checksum: pinned("0032_member_signup_email") }),
  mailActivityMessage({ checksum: pinned("0033_mail_activity_message") }),
  memberAuth({ checksum: pinned("0034_member_auth") }),
  memberExternalIdentities({ checksum: pinned("0035_member_external_identities") }),
  publishHistoryConfigJsonb({ checksum: pinned("0036_publish_history_config_jsonb") }),
  mediaSourceMetadata({ checksum: pinned('0037_media_source_metadata') }),
  newsletterSendingIndex({ checksum: pinned('0038_newsletter_sending_index') }),
  ownerRecoveryCodes({ checksum: pinned('0039_owner_recovery_codes') }),
  ownerMfa({ checksum: pinned('0040_owner_mfa') }),
  ownerPasskeys({ checksum: pinned('0041_owner_passkeys') }),
  optimisticConcurrencyVersions({ checksum: pinned('0042_optimistic_concurrency_versions') }),
  webhookSubscriptionCreatorKind({ checksum: pinned('0043_webhook_subscription_creator_kind') }),
  agentPauseCreatorKind({ checksum: pinned('0044_agent_pause_creator_kind') }),
  mediaCaptions({ checksum: pinned('0045_media_captions') }),
  mediaDescription({ checksum: pinned('0046_media_description') }),
  changeSetActorKind({ checksum: pinned('0047_change_set_actor_kind') }),
  blobGcJournal({ checksum: pinned('0048_blob_gc_journal') }, {}),
  ledgerActorKind({ checksum: pinned('0050_ledger_actor_kind') }, {}),
  postgresBigintCounters({ checksum: pinned('0051_postgres_bigint_counters') }, {}),
  // The independent steps share a sequence number. Keep their published IDs in lexical order.
  mailSendLedgerErrorMessage({ checksum: pinned('0052_mail_send_ledger_error_message') }, {}),
  personalExecutionProviders({ checksum: pinned('0052_personal_execution_providers') }),
  personalByokHarness({ checksum: pinned("0053_personal_byok_harness") }),
];

export const CHAT_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  chatBaseline(pinned("chat/0000_chat_baseline")),
  sqliteChatTables(pinned("chat/0001_sqlite_chat_tables")),
  durableRunAttempts({ checksum: pinned("chat/0002_durable_run_attempts") }, {}),
  activeRunIndex({ checksum: pinned("chat/0003_active_run_index") }, {}),
  chatPinned({ checksum: pinned("chat/0004_chat_pinned") }, {}),
  scrubAssistantChatTitles({ checksum: pinned("chat/0049_scrub_assistant_chat_titles") }, {}),
];

/** `project.db`'s own history (files under `project/`, pinned as `project/NNNN_name`). */
export const PROJECT_LEDGER_TABLE = "tovu_project_migrations";
export const PROJECT_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  projectVault(pinned("project/0000_project_vault")),
  projectCredentialKinds(pinned("project/0001_project_credential_kinds")),
  siteKeyAttachments({ checksum: pinned("project/0002_site_key_attachments") }),
];

/** Opt-in history: dormant commerce never creates catalog tables at ordinary CMS boot. */
export const COMMERCE_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  commerceCatalog({ checksum: pinned("commerce/0000_catalog") }),
];

/** Apply the host catalog once on commerce activation; the shared runner serializes concurrent calls.
 * @param required.kernel Content database kernel, already migrated through the core history.
 * @returns Applied step ids and diagnostics; activation handles failures without stopping the CMS.
 * @complexity One bounded schema step on first activation, one ledger read thereafter.
 */
export function migrateCommerceDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, _optional: Record<string, never> = {}): Promise<MigrationReport> {
  return runMigrations({ kernel, steps: COMMERCE_MIGRATIONS }, { ledgerTable: COMMERCE_LEDGER_TABLE });
}

/** Brings a project database (`project.db`, SQLite; see `project-store.ts`) to head. */
export function migrateProjectDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, _optional: Record<string, never> = {}): Promise<MigrationReport> {
  return runMigrations({ kernel, steps: PROJECT_MIGRATIONS }, { ledgerTable: PROJECT_LEDGER_TABLE });
}

/** Brings a content database (any dialect) to head. See `runner.ts`. */
export function migrateContentDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, optional: {
  backupPath?: string;
  onBackupError?: (input: { error: unknown; backupPath: string }) => void;
  onBackupComplete?: (input: { backupPath: string }) => Promise<void>;
} = {}): Promise<MigrationReport> {
  return runMigrations({ kernel, steps: CONTENT_MIGRATIONS }, { ...optional, ledgerTable: LEDGER_TABLE });
}

/**
 * Brings the AI chat tables to head. Postgres/PGlite: `kernel` is the database's plain (unscoped)
 * kernel; tables and ledger `tovu_chat_migrations` in the `ai_chat` schema. SQLite: `kernel` is the
 * site's `chat.db`; same ledger, no schema.
 */
export function migrateChatDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, optional: {
  backupPath?: string;
  onBackupComplete?: (input: { backupPath: string }) => Promise<void>;
} = {}): Promise<MigrationReport> {
  const schema = kernel.dialect === "postgres" ? AI_CHAT_SCHEMA : undefined;
  return runMigrations({ kernel, steps: CHAT_MIGRATIONS }, { ...optional, ledgerTable: CHAT_LEDGER_TABLE, schema });
}

export { type MigrationReport } from "./runner.js";
