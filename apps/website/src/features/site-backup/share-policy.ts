import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import type { TransformParams } from "@jini-ai/core/contracts/site/cms-media";

import { archiveRefusalName, SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";

/** A version mismatch needs a new export from the source, never an update to the recipient. */
export const SHARE_VERSION_MISMATCH_MESSAGE = "This ZIP was made by a different Tovu version. Export the site again from an updated Tovu, then import the new ZIP.";
/** Private worker exit contract: distinguish schema refusal without exposing untrusted SQL/errors. */
export const IMPORT_SCHEMA_MISMATCH_EXIT_CODE = 2;
/** Private worker exit contract: exit 3 accompanies application-owned refusal.txt, never raw SQL errors. */
export const IMPORT_REFUSAL_EXIT_CODE = 3;

export const SHARE_TABLES = new Set([
  "workspaces", "posts", "presentation_settings", "menus", "nav_location_bindings",
  "content_types", "entries", "taxonomies", "terms", "entry_terms", "media",
  "media_slug_history", "asset_blobs", "asset_renditions", "transform_registry",
  "entry_refs", "widget_region_bindings", "form_definitions", "redirects", "member_tiers",
  "site_consent_revisions", "site_consent_heads", "agent_pause_holds",
]);

/** These obsolete/private tables can exist outside today's schema after an upgrade. */
export const SHARE_LEGACY_PRIVATE_TABLES = new Set([
  "site_assistant_credentials", "admin_execution_credentials", "media_provider_credentials",
  "custom_credential_sets", "publish_content_peers", "database_transfer_destinations",
  "vendor_credential_sets", "source_control_credential_sets", "publish_credential_sets",
  "principals", "identity_users", "sessions", "api_keys", "principal_roles", "principal_policies",
  "roles", "policies", "role_policies", "policy_permissions", "setting_values_user",
  "members", "member_sessions", "member_magic_tokens", "member_subscriptions", "member_consents",
  "member_revisions", "secrets_vault", "external_mcp_servers", "external_mcp_tool_approvals",
  "oauth_device_authorizations", "oauth_pending_authorizations", "agent_tool_attempts",
  "conversation_tool_approvals", "assistant_conversation_tool_approvals", "assistant_run_attempts", "assistant_run_attempt_events",
  "_plugin_identity", "_plugin_migrations", "_plugin_migration_journal",
]);

// The archive uses the original extension for Library documents. Ordinary files keep their cap.
function exceedsFileLimit({ path, bytes }: { path: string; bytes: number }, documentProbe: boolean): boolean {
  if (bytes <= SHARE_LIMITS.maxFileBytes || path === "database/content.db" || path === "content.db") return false;
  const extension = /^media\/[^/]+\.([a-z0-9]+)$/.exec(path)?.[1];
  // After import validation the projection has replaced archive names with content keys.
  const projected = /^uploads\/ws\/[^/]+\/blobs\/[a-f0-9]{2}\/[a-f0-9]{64}$/.test(path);
  if (!documentProbe && !projected && !(extension && Object.hasOwn(DOCUMENT_CONTENT_TYPES, extension))) return true;
  if (bytes > MAX_DOCUMENT_BYTES) {
    throw new SiteShareRefusal({ code: "LIMIT_EXCEEDED", message: `Library document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB limit.` });
  }
  return false;
}

/** Reject before allocating or uploading. No required content is silently skipped. O(n). */
export function checkShareLimits(required: { files: readonly { path: string; bytes: number }[]; totalBytes?: number }, { documentProbe = false }: { documentProbe?: boolean } = {}): void {
  if (required.files.length > SHARE_LIMITS.maxFiles) throw new SiteShareRefusal({ code: "LIMIT_EXCEEDED", message: "Share exceeds the 2,000-file cap. Reduce the site or wait for streaming exports." });
  const total = required.files.reduce((sum, file) => sum + file.bytes, 0);
  if (Math.max(total, required.totalBytes ?? 0) > SHARE_LIMITS.maxExpandedBytes) throw new SiteShareRefusal({ code: "LIMIT_EXCEEDED", message: "Share exceeds the 300 MiB expanded cap. Reduce the site or wait for streaming exports." });
  const large = required.files.find(file => exceedsFileLimit(file, documentProbe));
  if (large) throw new SiteShareRefusal({ code: "LIMIT_EXCEEDED", message: `Share file '${archiveRefusalName({ name: large.path })}' exceeds the 64 MiB ordinary-file cap.` });
}

export type ArchiveMediaSource = import("@jini-ai/devops/backup/site/archive-media").ArchiveMediaSource<TransformParams>;
export type ShareDatabaseProjection = import("@jini-ai/devops/backup/site/share-database/projection").ShareDatabaseProjection<TransformParams>;
export type ShareDatabaseSanitizer = import("@jini-ai/devops/backup/site/share-preparation-steps").ShareDatabaseSanitizer<ShareDatabaseProjection>;
