import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import type { zipFolderFiles } from "@jini-ai/agent-plugins/folder-zip";
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import {
  createSiteShareBackend as createEngineSiteShareBackend,
  type SiteShareBackend, type SiteShareBackendOptional, type SiteShareBackendRequired, type SiteShareHost,
} from "@jini-ai/devops/backup/site/share-backend";
import { staticCopyLimitations, type StaticSitePorts } from "@jini-ai/devops/backup/site/static-copy";
import type { BundledExportFilePolicy } from "@jini-ai/devops/backup/site/bundled-export-file-policy";
import type { SiteSavedKeysPort } from "@jini-ai/devops/backup/site/saved-keys-port";
import type { SiteSharePlanContent } from "./plan-content.js";
import type { prepareShareContent } from "./share-preparation.js";
import { buildShareZip, buildStaticSiteZip } from "./share-zip.js";
import { omitSecretFiles } from "./share-secret-omission.js";
import type { OwnedTempRootScope } from "@jini-ai/devops/backup/site/owned-temp-root";
import { siteStaticCopyRoot, siteTempRoot } from "#src/platform/temp/site-temp-roots";
import { captureStaticSite } from "./static-download-host.js";
import { createSiteShare, acknowledgeSiteShare, isOwnShareFolder, revokeSiteShare } from "./share-service.js";
import type { ShareDelivery } from "@jini-ai/devops/backup/site/share-hosting";
import { type SiteShareRegistry } from "./share-registry.js";
import { newShareIdentity } from "@jini-ai/devops/backup/site/share-registry";
import { allocateStaticExportThemes, parseStaticExportInput } from "./static-export-selection.js";
import { checkShareLimits } from "./share-policy.js";
import { SHARE_EXPIRY_HOST, SHARE_OWN_FOLDER_PROVIDER } from "./share-expiry.js";

/** Server-only findings per built static archive. The engine reports them only on the one create answer,
 * so they are carried to the record step to be stored as notices, which every export row shows. */
const SERVER_ONLY_FINDINGS = new WeakMap<object, readonly string[]>();

/** The README's "Needs a server" lines across the selected themes, once each. O(n) findings. */
function serverOnlyFindings({ copies }: { copies: readonly Parameters<typeof staticCopyLimitations>[0][] }, _options = {}): readonly string[] {
  const lines = copies.flatMap(copy => staticCopyLimitations(copy, { download: true }));
  return [...new Set(lines.filter(line => line.startsWith("Needs a server")))];
}

/** Tovu's collaborators, limits, redaction rules and copy for the engine share backend. */
const SITE_SHARE_HOST: Omit<SiteShareHost, "buildShareZip"> = {
  // Applies the engine diagnostics rules plus the host API-key shape (owner decision B258: no host key prefix in Jini).
  redact: redactSecretShapes,
  isClosedFailure: ({ cause }) => cause instanceof DatabaseDiskSpaceError,
  noThemeId: NO_THEME_ID,
  zipOnlyMessage: "ZIP ready. Download zip only. Connect a deployed Tovu site or S3-compatible storage to get a link.",
  downloadUrl: ({ site, shareId }) => `/api/admin/v1/workspaces/${encodeURIComponent(site)}/site-shares/${shareId}/download`,
  appVersionOf: ({ content }: { content: SiteSharePlanContent }) => content.tovuVersion,
  checkShareLimits, newShareIdentity, allocateStaticExportThemes, parseStaticExportInput, captureStaticSite, isOwnShareFolder,
  // The engine treats registry/delivery/zip/themes as opaque values it only hands back; they are always this host's own.
  buildStaticSiteZip: async (required, optional) => {
    const input = required as Parameters<typeof buildStaticSiteZip>[0];
    const archive = await buildStaticSiteZip(input, optional);
    SERVER_ONLY_FINDINGS.set(archive, serverOnlyFindings({ copies: input.copies ?? [input.copy] }));
    return archive;
  },
  createSiteShare: (required, optional) => {
    const input = required as Parameters<typeof createSiteShare>[0];
    const options = optional as NonNullable<Parameters<typeof createSiteShare>[1]>;
    const findings = SERVER_ONLY_FINDINGS.get(input.archive as object) ?? [];
    return createSiteShare(input, findings.length ? { ...options, notices: [...(options.notices ?? []), ...findings] } : options);
  },
  acknowledgeSiteShare: (required, optional) => acknowledgeSiteShare(required as Parameters<typeof acknowledgeSiteShare>[0], optional as Parameters<typeof acknowledgeSiteShare>[1]),
  revokeSiteShare: (required, optional) => revokeSiteShare(required as Parameters<typeof revokeSiteShare>[0], optional as Parameters<typeof revokeSiteShare>[1]),
  // P11 ST-12a/b: only this server's own share folder can host an expiring link; day choices and wording are Tovu's.
  ownFolderProvider: SHARE_OWN_FOLDER_PROVIDER, expiry: SHARE_EXPIRY_HOST,
};
/** The engine backend, whose registry is this host's concrete registry (routes also disable/delete through it). */
export type HostSiteShareBackend = SiteShareBackend & { readonly registry: SiteShareRegistry };

type ShareBackendRequired = {
  registry: SiteShareRegistry;
  site: string;
  siteDir?: string;
  prepare: (required: { signal: AbortSignal; includeSavedKeys?: boolean; shareId: string; workspaceId: string }) => ReturnType<typeof prepareShareContent>;
  zip: typeof zipFolderFiles;
  delivery: (required: { provider?: string; binding?: string }) => Promise<ShareDelivery | undefined>;
  ownerPrincipalId?: PromiseLike<string> | string;
  savedKeys?: Pick<SiteSavedKeysPort, "reveal">;
  staticSite?: StaticSitePorts;
  /** A fresh export-local bundled-file policy per archive (it caches resolved package roots for one export only). */
  createBundledFilePolicy: () => BundledExportFilePolicy;
  blockSecretLookingExports?: () => Promise<boolean>;
};

/** Binds the engine share backend to this host's collaborators; see `SITE_SHARE_HOST`. Each backup
 * archive gets a fresh bundled-file policy from the injected `createBundledFilePolicy`. */
export function createSiteShareBackend(required: ShareBackendRequired, optional: SiteShareBackendOptional = {}): HostSiteShareBackend {
  const { createBundledFilePolicy, siteDir, blockSecretLookingExports, ...engineRequired } = required;
  const staticCopyRoot: OwnedTempRootScope | undefined = siteDir
    ? input => siteTempRoot(siteStaticCopyRoot({ siteDir }))(input)
    : undefined;
  // On by default, and on whenever the setting cannot be read.
  const leaveOutSecrets = () => orFallback({
    work: async () => (await blockSecretLookingExports?.()) !== false,
    fallback: true,
    step: "Read the export credential-protection setting",
  }, { observe: ({ error, step }) => console.warn(`[site-share] ${step} failed; using the default.`, describeErrorForLog({ err: error })) });
  const host: SiteShareHost = {
    ...SITE_SHARE_HOST,
    captureStaticSite: (ports, options) => captureStaticSite(ports, { ...options, ...(staticCopyRoot ? { tempRoot: staticCopyRoot } : {}) }),
    // Secret-looking files are already left out by now. A warning that remains is about page text,
    // settings or an upload, which cannot be dropped.
    // Both archive builders record warnings before this step. Refuse before storing or delivering
    // bytes so a warned artifact cannot be created while this protection is enabled.
    createSiteShare: async (input, options) => {
      if (options?.credentialWarnings?.length && await leaveOutSecrets()) {
        throw new SiteShareRefusal({ code: "UNSAFE_FILE", message: "Page text, settings or uploaded media seem to hold a password or key, and leaving them out would break the export. Remove it and export again." });
      }
      return SITE_SHARE_HOST.createSiteShare(input, options);
    },
    buildStaticSiteZip: async (zipRequired, zipOptional) => SITE_SHARE_HOST.buildStaticSiteZip(zipRequired, { ...zipOptional, leaveOutSecretFiles: await leaveOutSecrets() } as typeof zipOptional),
    buildShareZip: async (zipRequired, zipOptional) => {
      const input = zipRequired as Parameters<typeof buildShareZip>[0];
      const bundledFilePolicy = createBundledFilePolicy();
      const plan = await leaveOutSecrets() ? await omitSecretFiles({ plan: input.plan, bundledFilePolicy }, zipOptional) : input.plan;
      return buildShareZip({ ...input, plan }, { ...zipOptional, bundledFilePolicy });
    },
  };
  return createEngineSiteShareBackend({ ...(engineRequired as unknown as Omit<SiteShareBackendRequired, "host">), host }, optional) as HostSiteShareBackend;
}
