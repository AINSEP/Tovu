/**
 * @file Barrel for site-dir's cross-module data contract (ADS-memory/reports/architecture/
 * 2026-08-13-api-surface-trace-A.md, proposal S-1).
 *
 * Boot-only functions (`boot-site-dir.ts`, `init-site.ts`, `read-site-dir.ts`,
 * `resolve-install-dir-target.ts`, `resolve-workspace.ts`, `schema-guard.ts`'s guard) are deliberately
 * NOT re-exported here — each has exactly one caller in `cli/**`/`apps/website/src/server/runtime/composition/deps.ts`'s own boot
 * sequence, so there is nothing to consolidate behind a door. Only the typed exit-code errors
 * and `ConfigJson` — the shapes `cli/errors.ts` and `cli/commands/serve.ts` need — live here.
 *
 * `site-root.ts` IS re-exported, unlike the boot-only files above, because it is the opposite
 * case: three independent callers in three different top-level modules (`apps/website/src/server/runtime/composition/deps.ts`,
 * `features/skills/layout.ts`, `features/agent-plugins/layout.ts`) that each used to compute
 * `<cwd>/infra/...` for themselves. That is exactly the "cross-module data contract" this barrel
 * exists for, and routing the two feature callers through the door keeps them off a deep import
 * (`no-deep-imports:site-dir`).
 *
 * `site-registry.ts`/`active-site.ts` joined 2026-09-04 (sites-switcher decision) for the same
 * reason: their one caller, the admin "Sites" route module
 * (`server/inbound/admin-http/routes/system/sites.ts`), sits outside `site-dir` and outside the
 * `COMPOSITION_ROOTS` exemption list, so `no-deep-imports:site-dir` requires the door.
 *
 * `duplicate-site.ts` joined 2026-09-05 for the identical reason: its caller is the new `sites`
 * assistant-tool domain (`features/sites/tool-registrations.ts`), also outside `site-dir`.
 */
export { resolveSiteRoot, pinDefaultSiteRoot } from "./site-root.js";
/**
 * `product-root.ts` joined 2026-09-10: `features/fs-files/layout.ts` is the first `features/**`
 * caller of `resolveProductRoot` (every prior caller — `init-site.ts`, `read-template.ts`,
 * `server/runtime/composition/deps.ts` — is either inside `site-dir` itself or a composition root),
 * so it needs the same door `site-root.ts` above already opened for `features/skills/layout.ts`/
 * `features/agent-plugins/layout.ts` (`no-deep-imports:platform/site-dir` is `error`-severity — see
 * the generated rules in `.dependency-cruiser.mjs`).
 */
export { bundledAgentPluginsDir, resolveAppDistDir, resolveCheckoutRoot, resolveProductRoot } from "./product-root.js";
export { DEFAULT_OWNER_PASSWORD, resolveNewSiteAdminPassword } from "./new-site-owner.js";
export {
  SiteCorruptError,
  SiteDirInvalidError,
  SiteNewerThanRuntimeError,
  InitDirNotEmptyError,
  ValidationError,
  InternalError,
} from "./errors.js";
export type { ConfigJson, SiteStorage } from "./types.js";
/**
 * `repair-site.ts` itself stays off this barrel for the same reason `init-site.ts`/`boot-site-dir.ts`
 * do — its one caller is `cli/commands/adopt.ts`'s own composition. Its ERROR class is the
 * exception, and belongs here for the identical reason every other error class above does:
 * `cli/errors.ts` maps it to an exit code, and `cli/errors.ts` is not a composition root, so the
 * door is the only way it can reach the type (`no-deep-imports:site-dir`).
 */
export { SiteRepairRefusedError, type SiteRepairRefusalReason } from "./repair-site.js";
export {
  listSites,
  assertPortableSiteName,
  reconcileSiteCreation,
  describeSiteBinding,
  describeSiteBindingForDir,
  includeServingSite,
  listSitesForBinding,
  switcherBaseForBinding,
  siteCreationBaseForBinding,
  SITE_NAME_PATTERN,
  type SiteListEntry,
  type ServingSiteListEntry,
  type ListSitesOptional,
  type CreateSitePort,
  candidateSiteDirs,
  readSiteCandidate,
} from "./site-registry.js";
/** Site copies: `features/site-backup` matches a portable copy to local sites by their shared identity. */
export { ensureSharedSiteId, existingCopyId } from "./shared-site-id.js";
export {
  persistActiveSite,
  readPersistedActiveSite,
} from "./active-site.js";
export { duplicateSite, type DuplicateSiteResult } from "./duplicate-site.js";
/**
 * `site-switcher-enabled.ts` joined 2026-09-26 from `server/runtime/composition/`: its callers are
 * the admin "Sites" route module and `assistant/tool-registrations.ts`, and the latter importing the
 * composition root was an `assistant <-> server` module cycle.
 */
export { isSiteSwitcherEnabled } from "./site-switcher-enabled.js";
/**
 * `runtimeSchemaVersion` joined 2026-09-21: `features/site-backup/tool-registrations.ts` stamps it
 * into every backup plan, and it is the first `features/**` caller of `schema-guard.ts`. The guard
 * itself (`compareSchemaVersion`) stays boot-only, off this barrel (`no-deep-imports:platform/site-dir`
 * is `error`-severity).
 */
export { runtimeSchemaVersion, isBundledSchemaIdentity } from "./schema-guard.js";
/**
 * `findSiteKeyDependentData` joined 2026-09-29: the admin site key route (`server/inbound/**`)
 * reads it to report `"missing-with-data"` on every storage kind, and the boot callers inject it
 * into `ensureSiteKey`.
 */
export { findSiteKeyDependentData } from "./site-key-dependent-data.js";
// Share the listener ownership types without loading boot modules through this barrel.
export type { BootSiteDirResult } from "./boot-site-dir.js";
export type { claimSiteRunning } from "./site-running.js";
/** Activation observes the same lease owner as server boot, through this domain's public door. */
export { readSiteRunning, runningSiteUrl } from "./site-running.js";

// Archive rebuilding reads the same trusted starter template as site creation.
export { readTemplate } from "./read-template.js";

export { createSitesWorkspace, assertTestHomeIsolation, type SitesWorkspace } from "./sites-home.js";
export { buildSiteMetaForNewKey } from "./key-only-site-meta.js";
export { STORAGE_SECRET_FILENAME } from "./layout.js";
export { waitForLocalAdminBuild } from "./local-admin-bundle.js";
export {
  LocalSiteError,
  createLocalSiteSupervisor,
  startLocalSiteWhenRunning,
  assertLocalSiteName,
  type LocalSiteSupervisorPort,
  type LocalSiteProcessPort,
  type LocalSiteProcess,
} from "./local-site-supervisor.js";
// Serving-host boot binds this site's dev-session persistence through the public site-dir door.
export { createLocalSiteIntentStore } from "./local-site-intent.js";
export {
  trashSite,
  restoreSite,
  permanentlyDeleteTrashedSite,
  siteTrashName,
  listSiteTrash,
} from "./site-trash.js";
