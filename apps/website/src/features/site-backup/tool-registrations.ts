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
import { planSiteBackup, pushSiteBackup, type TovuSiteBackupDeps } from "./backup-service.js";
import { SHARE_EXPIRY_DAYS, isShareExpiryChoice } from "./share-expiry.js";
import { parseStaticExportInput } from "./static-export-selection.js";

const backup = bindSiteBackupTools({
  importDescription: "Install a Tovu site from a share URL or uploaded .tovu.zip into a NEW separate site. Use when the user says ‘install the site at this link’. Existing sites are never overwritten. Returns owner setup and opening instructions.",
  commitDescription: "Commit message. Optional; defaults to 'Tovu site backup: <site name> (<time>)'.",
  shareDescription: "Export THIS SITE to a portable .tovu.zip share: all pages/posts including drafts, scheduled content and autosaves, media (including object storage), themes, menus, portable plugins and settings. Rendered HTML is a separate download through site_export_static. Accounts, sessions, API keys, vault/legacy credentials, chats and operational history are excluded by a fresh-database allowlist. Anyone with the link receives unpublished content; revocation cannot recall downloads. Uses persistent running-server storage or the configured S3-compatible artifact capability. With no public storage it returns a ZIP download and setup instructions, never a localhost share link. Caps: 300 MiB expanded/archive, 10,000 files; unsupported populated plugin tables are refused by name. Theme, plugin and skill files that seem to hold a password or key are left out by default and named in notices; the core.agentBehavior setting blockSecretLookingExports includes them (turning it off asks the person first). While it is on, an export whose page text, settings or uploads seem to hold one is refused. With it off, credential-looking content is included verbatim in owner downloads and credentialWarnings lists only paths and match kinds. When needsAcknowledgement is true, show the warnings and direct the person to acknowledge in Exports before downloading. Provider delivery refuses exports with credential warnings. Returns {shareId,url,bytes,sha256,downloadUrl,credentialWarnings,needsAcknowledgement}, or {jobId,phase,progress}; poll using that SAME jobId alone. On start only, set expiresInDays to a duration offered by site_transfer_context, or omit for Never.",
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

const shareCreateSchema = {
  type: "object", additionalProperties: false,
  properties: {
    jobId: { type: "string", description: "Only when polling. Do not send expiresInDays." },
    expiresInDays: { type: "integer", enum: SHARE_EXPIRY_DAYS, description: "Start only. Omit for Never." },
  },
};

const BACKUP_PLAN_ID = "site_backup_plan";
const STATIC_EXPORT_ID = "site_export_static";
const staticExportProgressGuidance = "While the export is running, use its message to tell the person what is happening. Poll with the same jobId.";
const staticExportProgress = {
  preparing: "Rendering pages and gathering files for your download.",
  "archive-or-upload": "Packing the site into a ZIP you can download.",
} as const;
const backupPlanDiscovery = "source_control_get_capabilities lists each host with its label, apiOrigin and maxFileBytes.";

export const siteBackupAgentToolCatalog: AgentToolDefinition[] = [
  ...backup.siteBackupAgentToolCatalog.map(tool => {
    if (tool.name === "site_share_create") return { ...tool, inputSchema: shareCreateSchema };
    if (tool.name === STATIC_EXPORT_ID) return { ...tool, description: `${tool.description}\n${staticExportProgressGuidance}` };
    if (tool.name === BACKUP_PLAN_ID) return { ...tool, description: `${tool.description}\n${backupPlanDiscovery}` };
    return tool;
  }),
  staticOptionsTool,
];

/** The refusal codes a timed-link start can return to the model: the codes site_share_create
 * documents, plus the share size caps. Any other failure reads as UNAVAILABLE. */
const TIMED_LINK_REFUSAL_CODES = ["INVALID_INPUT", "BUSY", "UNSAFE_FILE", "CANCELLED", "LIMIT_EXCEEDED", "INSUFFICIENT_STORAGE", "UNAVAILABLE"] as const;

/** Jini handles the default and polling variants. For a timed Tovu link use the
 * same backend as POST site-shares, which rechecks the destination at creation. */
function withShareExpiry({ registration, deps }: { registration: ToolRegistration; deps: TovuSiteBackupDeps }): ToolRegistration {
  if (registration.descriptor.id !== "site_share_create") return registration;
  return { ...registration, descriptor: { ...registration.descriptor, inputSchema: shareCreateSchema },
    handler: async (ctx, options) => {
      const input = requireInputRecord({ input: ctx.input });
      if (!Object.hasOwn(input, "expiresInDays")) return registration.handler(ctx, options);
      const principalId = ctx.principal.id;
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId, permission: "site-backup.push" }, { entityType: "site-backup" });
      const choice = { days: input.expiresInDays };
      if (Object.keys(input).length !== 1 || !isShareExpiryChoice(choice)) {
        return { ok: false, code: "INVALID_INPUT", message: "Set only expiresInDays to 7, 30 or 90 on start. Poll with jobId alone." };
      }
      const backend = deps.siteShareBackend;
      try {
        ctx.signal.throwIfAborted();
        if (!backend?.expiryChoices || !(await backend.expiryChoices({})).includes(choice.days)) {
          return { ok: false, code: "INVALID_INPUT", message: "This destination does not offer that expiry. Check the Export Site choices." };
        }
        ctx.signal.throwIfAborted();
        return await backend.create({ principalId, signal: ctx.signal, expiresInDays: choice.days });
      } catch (error) {
        ctx.signal.throwIfAborted();
        const code = TIMED_LINK_REFUSAL_CODES.find(known => error instanceof SiteShareRefusal && error.code === known) ?? "UNAVAILABLE";
        return { ok: false, code,
          message: "Could not create a timed link. Check storage and expiry options in Export Site." };
      }
    },
  };
}

/** Publish the same provider discovery guidance in the tool that actually executes. */
function withBackupPlanDiscovery({ registration }: { registration: ToolRegistration }): ToolRegistration {
  const { descriptor } = registration;
  if (descriptor.id !== BACKUP_PLAN_ID) return registration;
  return { ...registration, descriptor: { ...descriptor, description: `${descriptor.description}\n${backupPlanDiscovery}` } };
}

/** Keep the engine's machine phases for polling and supply text the assistant can show directly. */
function withStaticExportProgress({ registration }: { registration: ToolRegistration }, _optional = {}): ToolRegistration {
  const { descriptor, handler } = registration;
  if (descriptor.id !== STATIC_EXPORT_ID) return registration;
  return { ...registration, descriptor: { ...descriptor, description: `${descriptor.description}\n${staticExportProgressGuidance}` },
    handler: async (ctx, options) => {
      const result = await handler(ctx, options);
      if (!result || typeof result !== "object" || !("phase" in result)) return result;
      const { phase } = result;
      if (phase !== "preparing" && phase !== "archive-or-upload") return result;
      return { ...result, message: staticExportProgress[phase] };
    },
  };
}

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
        return { ok: false, code: "UNAVAILABLE", message: "This site has no static exporter configured. Open Sites and check the Export Site tab." };
      }
    } },
  });
  const registrations = backup.buildSiteBackupRegistrations(required, optional).map(registration =>
    withStaticExportProgress({ registration: withBackupPlanDiscovery({ registration: withShareExpiry({ registration, deps }) }) }));
  return [...registrations, ...options];
}

export function contributeSiteBackupTools(
  required: Record<string, never>, optional: Record<string, never> = {},
): ToolContributor<TovuSiteBackupDeps, AssistantSurfaceDeps> {
  const base = backup.contributeSiteBackupTools(required, optional);
  return { ...base, risk: new Map([...base.risk, ...staticOptionsRisk]),
    build: (deps, surfaces) => buildSiteBackupRegistrations({ deps, surfaces }, optional) };
}
