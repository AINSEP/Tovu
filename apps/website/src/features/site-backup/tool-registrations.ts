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
import { SHARE_EXPIRY_DAYS, isShareExpiryChoice } from "./share-expiry.js";
import { parseStaticExportInput } from "./static-export-selection.js";

const backup = bindSiteBackupTools({
  importDescription:
    "Install a portable Tovu site from a share URL or uploaded .tovu.zip archive into a brand-new separate site without overwriting any existing site.\n" +
    "Use when: the user asks to install, import, or clone a site from a Tovu share link or uploaded .tovu.zip file.\n" +
    "Don't use when: exporting this site into a share archive (use site_share_create instead), backing up this site to GitHub (use site_backup_push instead), or importing a single theme file (use theme_import_file_from_url instead).\n" +
    "Arguments: Supply the share URL or uploaded .tovu.zip source per schema.\n" +
    "Returns: Import result with owner setup and opening instructions for the newly created separate site.\n" +
    "Side effects: Creates a new separate local site from the archive; never overwrites or modifies existing sites.\n" +
    "Fails when: denies callers lacking site-backup permission (ForbiddenError), or throws validation/import errors for invalid URLs, malformed archives, or unsupported inputs.\n" +
    'Keywords: import site, install share link, restore tovu zip. Example requests: "Install the Tovu site from this share URL"; "Import this uploaded .tovu.zip archive as a new site".',
  commitDescription: "Commit message. Optional; defaults to 'Tovu site backup: <site name> (<time>)'.",
  shareDescription:
    "Export this site into a portable .tovu.zip share archive containing content (including drafts, scheduled items, and autosaves), media, themes, menus, portable plugins, and settings.\n" +
    "Use when: creating a portable .tovu.zip export or share link for this site, or polling an in-progress export job by its jobId.\n" +
    "Don't use when: exporting static rendered HTML (use site_export_static instead), checking static export theme choices (use site_export_static_options instead), backing up to GitHub (use site_backup_push instead), or importing a share (use site_import_create instead).\n" +
    "Arguments: Omit all arguments to start a Never-expiring share; pass expiresInDays alone (7, 30, or 90, matching an expiry offered by site_transfer_context) only when starting a timed link; pass jobId alone when polling a running job (never combine jobId and expiresInDays).\n" +
    "Returns: { shareId, url, bytes, sha256, downloadUrl, credentialWarnings, needsAcknowledgement } when complete (direct the user to acknowledge in Exports if needsAcknowledgement is true), or { jobId, phase, progress } while running; on timed-link refusal returns { ok: false, code, message }.\n" +
    "Side effects: Builds and stores a portable .tovu.zip archive (up to 300 MiB / 2,000 files; excludes accounts, sessions, API keys, credentials, chats, and history); anyone with the link receives unpublished drafts and revocation cannot recall completed downloads.\n" +
    "Fails when: denies callers lacking site-backup.push (ForbiddenError), refuses unsupported populated plugin tables or oversized exports, refuses provider delivery when credentialWarnings exist, or returns { ok: false, code: 'INVALID_INPUT' | 'UNAVAILABLE' | SiteShareRefusal.code, message } on invalid expiry/jobId mix or unavailable storage.\n" +
    'Keywords: export site zip, create share link, portable site backup. Example requests: "Export my website as a shareable .tovu.zip link"; "Create a 7-day export link for this site".',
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
  description:
    "List the active theme and all themes offered by this site's static HTML export picker.\n" +
    "Use when: checking which themes can be selected for static HTML export before running site_export_static.\n" +
    "Don't use when: actually running a static HTML export (use site_export_static instead), creating a portable .tovu.zip share (use site_share_create instead), or listing all installed themes and files (use content_read.theme or theme_list instead).\n" +
    "Arguments: Takes no arguments; pass an empty object {}.\n" +
    "Returns: Static export theme options payload naming the active theme and available selectable themes, or { ok: false, code: 'UNAVAILABLE', message } when static export is not configured.\n" +
    "Side effects: None; read-only query. Never starts an export.\n" +
    "Fails when: denies callers lacking site-backup.push, throws ToolInputError on unexpected arguments, or returns { ok: false, code: 'UNAVAILABLE', message } if site folder/private artifact storage or static exporter is unavailable (SiteShareRefusal).\n" +
    'Keywords: static export themes, exportable themes, HTML export options. Example requests: "Which themes can I export as static HTML?"; "Check the available theme choices for static export".',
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

export const siteBackupAgentToolCatalog: AgentToolDefinition[] = [
  ...backup.siteBackupAgentToolCatalog.map(tool => tool.name === "site_share_create" ? { ...tool, inputSchema: shareCreateSchema } : tool),
  staticOptionsTool,
];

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
        return { ok: false, code: error instanceof SiteShareRefusal ? error.code : "UNAVAILABLE",
          message: "Could not create a timed link. Check storage and expiry options in Export Site." };
      }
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
        return { ok: false, code: error.code, message: "This site has no static exporter configured. Open Sites and check the Export Site tab." };
      }
    } },
  });
  return [...backup.buildSiteBackupRegistrations(required, optional).map(registration => withShareExpiry({ registration, deps })), ...options];
}

export function contributeSiteBackupTools(
  required: Record<string, never>, optional: Record<string, never> = {},
): ToolContributor<TovuSiteBackupDeps, AssistantSurfaceDeps> {
  const base = backup.contributeSiteBackupTools(required, optional);
  return { ...base, risk: new Map([...base.risk, ...staticOptionsRisk]),
    build: (deps, surfaces) => buildSiteBackupRegistrations({ deps, surfaces }, optional) };
}
