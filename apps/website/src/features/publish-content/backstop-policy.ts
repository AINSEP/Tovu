import { checkTreePath, credentialBaseName, normalizeMode } from "@jini-ai/cms/publish/content/file-tree-policy";
import type { RawBackstopPolicy, RawFilePolicy } from "@jini-ai/cms/publish/content/backstop-refusal";
import { scanTextForSecrets } from "@jini-ai/diagnostics/redaction/secrets-only";

/** CMS-specific, immutable boundaries, run on BOTH peers. Neither a grant nor a confirmation
 * can relax these. Plugin tables are allowed (owner B3, 2026-10-04), subject to the same rules. */
export const BACKSTOP_DENIED_TABLE_PATTERNS: readonly RegExp[] = [
  /(?:^|_)(?:members?|identity|principals?|sessions?|roles?|polic(?:y|ies))(?:_|$)/i,
  /^api_keys(?:_|$)/i, /credential/i, /^composio_/i,
  /^(?:origin_settings|deployment|publish_content|publish_trust|publish_backstop|webhook|form_submissions|analytics|redirect_hits|change_sets|outbox|trashed_items)(?:_|$)/i,
  /^(?:sqlite_|__?drizzle|drizzle_|migration)/i,
  /^(?:tovu_(?:chat_)?migrations|schema_migrations)(?:_|$)/i,
];
/** Sealed credentials and private/per-install CORE tables, denied by exact name independent of
 * their column names, so a renamed column can never make them sendable. Classified from the migrated
 * schema; backstop-policy.private-tables.unit.test.ts fails when a new core table is left
 * unclassified. Plugin tables keep the generic rules. */
export const BACKSTOP_DENIED_CORE_TABLES: ReadonlySet<string> = new Set([
  "secrets_vault",
  "mail_suppression", "mail_suppression_removals", "mail_feedback_inbox",
  "site_consent_heads", "site_consent_revisions",
  "setting_values_user", "setting_revisions",
  "external_mcp_tool_approvals", "agent_tool_attempts", "form_delivery_jobs", "form_delivery_plans",
  "domain_binding", "publish_history", "deployments", "plugin_activations", "workspaces",
  "database_write_watermark", "site_title_preexisting_workspaces", "change_set_items",
  // This install's assistant-switch resume hold (0044): copying it would pause another site's agent work.
  "agent_pause_holds",
  "search_index_retired", "search_index_targets", "search_index_watermarks",
  "post_search_document", "post_search_fts", "post_search_fts_config", "post_search_fts_data", "post_search_fts_docsize", "post_search_fts_idx",
]);
export const BACKSTOP_DENIED_COLUMN_PATTERN = /secret|token|password|_hash$|key/i;
export const BACKSTOP_DENIED_FILE_ROOTS = [
  "agent-plugins", "plugins", "skills", "uploads", "ops", "out", ".git", "node_modules", ".publish-staging", ".publish-previous",
] as const;
export const BACKSTOP_LIMITS = { rows: 200, files: 50, bytes: 50 * 1024 * 1024, scanBytes: 1024 * 1024 } as const;

export function checkRawTable(
  { table, columns }: { table: string; columns: readonly string[] },
  _optional = {},
): string | null {
  if (!/^[A-Za-z_]\w*$/.test(table)) return "The table name is not a valid database identifier.";
  if (BACKSTOP_DENIED_CORE_TABLES.has(table.toLowerCase()) || BACKSTOP_DENIED_TABLE_PATTERNS.some((pattern) => pattern.test(table))) {
    return `Table '${table}' holds private or per-install data and is never sent.`;
  }
  for (const column of columns) {
    if (!/^[A-Za-z_]\w*$/.test(column) || column === "__proto__") return "The column name is not a valid database identifier.";
    if (BACKSTOP_DENIED_COLUMN_PATTERN.test(column)) return `Column '${column}' may hold a key or password; this row is never sent.`;
  }
  return null;
}

export function checkRawFilePath(
  { relPath, isSymbolicLink = false }: { relPath: string; isSymbolicLink?: boolean },
  _optional = {},
): string | null {
  if (isSymbolicLink) return "Links are never sent; choose a regular file inside the site folder.";
  // A raw file can start at the site root, unlike a typed tree. Apply the deny-list at EVERY
  // component so a directory named .env (or a nested database backup) cannot evade it.
  const shape = checkTreePath({ relPath });
  if (shape) return shape;
  if (/[:%\x01-\x1f\x7f]/.test(relPath)) return `File '${relPath}' has an unsafe path shape.`;
  for (const part of relPath.split("/")) {
    if (isProtectedRawComponent({ part })) {
      return `File '${relPath}' holds private data or belongs to a protected site folder and is never sent.`;
    }
  }
  return null;
}

export function checkRawValues(
  { values, table }: { values: Readonly<Record<string, unknown>>; table?: string },
  _optional = {},
): string | null {
  if (table?.toLowerCase().startsWith("setting_values_")) {
    const denied = checkInstallationSetting({ values });
    if (denied) return denied;
  }
  for (const [column, value] of Object.entries(values)) {
    if (typeof value !== "string") continue;
    const hit = scanTextForSecrets({ text: value })[0];
    if (hit) return `Value '${column}' looks like it holds a key (${hit.patternName}); it was not sent.`;
  }
  return null;
}

export function gapLabelFor(
  { item }: {
    item: { entityType: "raw-row"; table: string } | { entityType: "raw-file"; relPath: string };
  },
  _optional = {},
): string {
  return item.entityType === "raw-row" ? `table:${item.table}` : `folder:${item.relPath.split("/").slice(0, 2).join("/")}`;
}

/** Private names are denied at every depth, including backup and key suffix variants. */
function isProtectedRawComponent({ part }: { part: string }, _optional = {}): boolean {
  const lower = part.toLowerCase();
  if (BACKSTOP_DENIED_FILE_ROOTS.some((root) => root === lower) || lower.startsWith("restore-point-")) return true;
  return isPrivateRawName({ lower }) || isPrivateRawName({ lower: credentialBaseName({ name: part }) });
}

/** Checked on the name and on its backup-stripped base (`.npmrc.bak`, `tls.key~`). */
function isPrivateRawName({ lower }: { lower: string }, _optional = {}): boolean {
  if (lower.startsWith(".env") || /^\.mcp(?:\..*)?\.json$/.test(lower)) return true;
  if ([".npmrc", ".netrc", ".fs-custom-root.json", ".site-meta.json", ".storage-secret.json", "config.json"].includes(lower)) return true;
  return /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)/.test(lower) || /\.(?:pem|key|p12|pfx)(?:[.-]|$)/.test(lower) || /\.(?:db.*|sqlite.*)$/.test(lower);
}

/** Installation settings stay local independently of the generic secret scan. */
function checkInstallationSetting({ values }: { values: Readonly<Record<string, unknown>> }, _optional = {}): string | null {
  if (values.secret === 1 || values.secret === true || values.secret === "1") return "Secret settings are never sent.";
  const key = values.key;
  if (typeof key === "string" && (/^core\.(?:execution|privacy)\./.test(key) ||
    key === "core.instructions.custom" || key === "site.assistant.public_enabled")) {
    return `Setting '${key}' belongs to this installation and is never sent.`;
  }
  return null;
}

/** The immutable raw-send rules above, bound for the CMS preview that takes them injected. */
export const BACKSTOP_RAW_POLICY: RawBackstopPolicy = { checkRawTable, checkRawFilePath, checkRawValues };

/** The raw site-file adapter's host rules (deny-list, byte cap, mode normalizer), bound for injection. */
export const BACKSTOP_RAW_FILE_POLICY: RawFilePolicy = { checkRawFilePath, maxBytes: BACKSTOP_LIMITS.bytes, normalizeMode };
