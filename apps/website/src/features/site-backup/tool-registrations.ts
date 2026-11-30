import { bindSiteBackupTools } from "@jini-ai/devops/backup/site/tool-registrations";
import { parseSiteImportListQuery } from "@jini-ai/cms/admin-http/routes/system/site-imports";
import { siteBackupToolMetadata as toolMetadata } from "../../contracts/core/tool-metadata/index.js";
import { parseSiteImportInput } from "@jini-ai/devops/backup/site/import-backend";
import { ForbiddenError } from "@jini-ai/cms/core";
import { forbiddenRule, type ModelFacingErrorRule } from "@jini-ai/core/model-facing-tool-errors";
// `ToolInputError` specifically — the marker `@jini-ai/daemon`'s `ToolExecutor` reads to classify a
// rejection as the caller's to fix instead of redacting it into a message-stripped 500.
import { CustomCredentialValidationError } from "../custom-credentials/index.js";
import { planSiteBackup, pushSiteBackup, type SiteBackupToolDeps } from "./backup-service.js";
import { parseStaticExportInput } from "./static-export-selection.js";

/**
 * What reaches the model with its real reason instead of a redacted `INTERNAL_ERROR`. Input
 * validation (`CustomCredentialValidationError`) names a field and a rule, never a secret.
 * `CustomCredentialSecretStoreUnconfiguredError` is deliberately absent: it is caught and turned into
 * `CREDENTIAL_UNREADABLE` in `backup-service.ts`, and its own text must never be published.
 */
const SITE_BACKUP_MODEL_FACING_ERRORS: readonly ModelFacingErrorRule[] = [
  forbiddenRule({ domainPrefix: "SITE_BACKUP", error: ForbiddenError }),
  { error: CustomCredentialValidationError, code: "SITE_BACKUP_INVALID_INPUT" },
];

/** Contributes the site-backup tools — called once by `server/runtime/composition/
 *  tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`. */
const boundSiteBackupTools = bindSiteBackupTools({
  importDescription: "Install a Tovu site from a share URL or uploaded .tovu.zip into a NEW separate site. Use when the user says ‘install the site at this link’. Existing sites are never overwritten. Returns owner setup and opening instructions.",
  commitDescription: "Commit message. Optional; defaults to 'Tovu site backup: <site name> (<time>)'.",
  shareDescription: "Export THIS SITE to a portable .tovu.zip share: all pages/posts including drafts, scheduled content and autosaves, media (including object storage), themes, menus, portable plugins and settings. Rendered HTML is a separate download through site_export_static. Accounts, sessions, API keys, vault/legacy credentials, chats and operational history are excluded by a fresh-database allowlist. Anyone with the link receives unpublished content; revocation cannot recall downloads. Uses persistent running-server storage or the configured S3-compatible artifact capability. With no public storage it returns a ZIP download and setup instructions, never a localhost share link. Caps: 300 MiB expanded/archive, 2,000 files; unsupported populated plugin tables are refused by name. Credential-looking content is included verbatim in owner downloads; credentialWarnings lists only paths and match kinds. When needsAcknowledgement is true, show the warnings and direct the person to acknowledge in Exports before downloading. Provider delivery refuses exports with credential warnings. Returns {shareId,url,bytes,sha256,downloadUrl,credentialWarnings,needsAcknowledgement}, or {jobId,phase,progress}; poll using that SAME jobId to resume without creating another export.",
  toolMetadata,
  catalogModule: "features/site-backup/tool-registrations.ts",
  modelFacingErrors: SITE_BACKUP_MODEL_FACING_ERRORS,
  parseStaticExportInput,
  parseSiteImportInput,
  parseSiteImportListQuery,
  planSiteBackup,
  pushSiteBackup,
  resolveDeps: ({ deps }: { deps: SiteBackupToolDeps }) => deps,
}, {});

const BACKUP_ACKNOWLEDGEMENT_GUIDANCE = " For a private repository backup with credentialWarnings, show the owner every warned file path and kind, never secret values. The owner must explicitly confirm before you pass acknowledgeCredentialWarnings: true to site_backup_push. This keeps the owner's warned bytes unchanged. Without that acknowledgement the push refuses and explains how to confirm. Public share/delivery still refuses warned files; this acknowledgement applies only to private repository backups.";

// The published Jini catalog does not yet expose the owner's repository-only acknowledgement.
// Keep this host adapter on both discovery paths; validation and push safety remain in Jini.
export const siteBackupAgentToolCatalog = boundSiteBackupTools.siteBackupAgentToolCatalog.map(tool => {
  if (tool.name !== "site_backup_plan" && tool.name !== "site_backup_push") return tool;
  const description = tool.description + BACKUP_ACKNOWLEDGEMENT_GUIDANCE;
  if (tool.name === "site_backup_plan") return { ...tool, description };
  return { ...tool, description, inputSchema: {
    ...tool.inputSchema,
    properties: {
      ...(tool.inputSchema?.properties as Record<string, unknown>),
      acknowledgeCredentialWarnings: {
        type: "boolean",
        description: "Set true only after the owner has reviewed every warned path and kind and chosen to explicitly confirm a private repository backup with the original bytes unchanged. Omit or false to refuse warned files. Never use this for public share/delivery.",
      },
    },
  } };
});

const hostCatalog = new Map(siteBackupAgentToolCatalog.map(tool => [tool.name, tool]));

export function buildSiteBackupRegistrations(
  required: Parameters<typeof boundSiteBackupTools.buildSiteBackupRegistrations>[0],
  optional: Record<string, never> = {},
): ReturnType<typeof boundSiteBackupTools.buildSiteBackupRegistrations> {
  return boundSiteBackupTools.buildSiteBackupRegistrations(required, optional).map(registration => {
    if (registration.descriptor.id !== "site_backup_plan" && registration.descriptor.id !== "site_backup_push") return registration;
    const tool = hostCatalog.get(registration.descriptor.id);
    if (!tool) return registration;
    return { ...registration, descriptor: { ...registration.descriptor, description: tool.description, inputSchema: tool.inputSchema } };
  });
}

export function contributeSiteBackupTools(
  required: Record<string, never>,
  optional: Record<string, never> = {},
): ReturnType<typeof boundSiteBackupTools.contributeSiteBackupTools> {
  const contributor = boundSiteBackupTools.contributeSiteBackupTools(required, optional);
  return { ...contributor, build: (deps, surfaces) => buildSiteBackupRegistrations({ deps, surfaces }, {}) };
}
