import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { staticOptionsMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { bindSiteBackupTools, createSiteBackupModelFacingErrors } from "@jini-ai/devops/backup/site/tool-registrations";
import { parseSiteImportListQuery } from "@jini-ai/cms/admin-http/routes/system/site-imports";
import { siteBackupToolMetadata as toolMetadata } from "../../contracts/core/tool-metadata/index.js";
import { parseSiteImportInput } from "@jini-ai/devops/backup/site/import-backend";
import { ForbiddenError } from "@jini-ai/cms/core";
import { CustomCredentialValidationError } from "../custom-credentials/index.js";
import { planSiteBackup, pushSiteBackup } from "./backup-service.js";
import type { TovuSiteBackupDeps } from "./host-policy.js";
import { parseStaticExportInput } from "./static-export-selection.js";

const backup = bindSiteBackupTools({
  importDescription: "Install a Tovu site from a share URL or uploaded .tovu.zip into a NEW separate site. Use when the user says ‘install the site at this link’. Existing sites are never overwritten. Returns owner setup and opening instructions.",
  commitDescription: "Commit message. Optional; defaults to 'Tovu site backup: <site name> (<time>)'.",
  shareDescription: "Export THIS SITE to a portable .tovu.zip share: all pages/posts including drafts, scheduled content and autosaves, media (including object storage), themes, menus, portable plugins and settings. Rendered HTML is a separate download through site_export_static. Accounts, sessions, API keys, vault/legacy credentials, chats and operational history are excluded by a fresh-database allowlist. Anyone with the link receives unpublished content; revocation cannot recall downloads. Uses persistent running-server storage or the configured S3-compatible artifact capability. With no public storage it returns a ZIP download and setup instructions, never a localhost share link. Caps: 300 MiB expanded/archive, 2,000 files; unsupported populated plugin tables are refused by name. Credential-looking content is included verbatim in owner downloads; credentialWarnings lists only paths and match kinds. When needsAcknowledgement is true, show the warnings and direct the person to acknowledge in Exports before downloading. Provider delivery refuses exports with credential warnings. Returns {shareId,url,bytes,sha256,downloadUrl,credentialWarnings,needsAcknowledgement}, or {jobId,phase,progress}; poll using that SAME jobId to resume without creating another export.",
  toolMetadata,
  catalogModule: "features/site-backup/tool-registrations.ts",
  modelFacingErrors: createSiteBackupModelFacingErrors({ forbiddenError: ForbiddenError, validationError: CustomCredentialValidationError }, {}),
  parseStaticExportInput,
  parseSiteImportInput,
  parseSiteImportListQuery,
  planSiteBackup,
  pushSiteBackup,
  resolveDeps: ({ deps }: { deps: TovuSiteBackupDeps }) => deps,
}, {});

const staticOptionsTool: AgentToolDefinition = {
  name: "site_export_static_options", sideEffects: "none",
  authorization: { permission: "site-backup.push" },
  description: "List the active theme and the themes the static export picker offers. Does not start an export.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
};
const staticOptionsRisk: DerivedRiskByToolId = new Map([[staticOptionsTool.name, "none"]]);

export const siteBackupAgentToolCatalog: AgentToolDefinition[] = [...backup.siteBackupAgentToolCatalog, staticOptionsTool];

export function buildSiteBackupRegistrations(
  required: { deps: TovuSiteBackupDeps; surfaces: AssistantSurfaceDeps },
  optional: Record<string, never> = {},
): ToolRegistration[] {
  const { deps } = required;
  const options = buildDomainRegistrations({
    domain: "site-backup", catalogModule: "features/site-backup/tool-registrations.ts",
    catalog: indexCatalogById({ catalog: [staticOptionsTool] }), derivedRisk: staticOptionsRisk, metadata: staticOptionsMetadata,
    handlers: { site_export_static_options: async ctx => {
      refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input ?? {} }), allowed: [] });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: "site-backup.push" }, { entityType: "site-backup" });
      ctx.signal.throwIfAborted();
      if (!deps.siteShareBackend?.staticOptions) return { ok: false, code: "UNAVAILABLE", message: "Static export options require a site folder and private artifact storage." };
      try {
        return await deps.siteShareBackend.staticOptions({});
      } catch (error) {
        if (!(error instanceof SiteShareRefusal) || error.code !== "UNAVAILABLE") throw error;
        return { ok: false, code: error.code, message: "This site has no static exporter configured. Open Sites and check the Export Site tab." };
      }
    } },
  });
  return [...backup.buildSiteBackupRegistrations(required, optional), ...options];
}

export function contributeSiteBackupTools(
  required: Record<string, never>, optional: Record<string, never> = {},
): ToolContributor<TovuSiteBackupDeps, AssistantSurfaceDeps> {
  const base = backup.contributeSiteBackupTools(required, optional);
  return { ...base, risk: new Map([...base.risk, ...staticOptionsRisk]),
    build: (deps, surfaces) => buildSiteBackupRegistrations({ deps, surfaces }, optional) };
}
