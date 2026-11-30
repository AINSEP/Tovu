import type { Clock } from "@jini-ai/core/primitives";
import type { SecretSealerPort } from "@jini-ai/core/contracts/vault";
import type { ContentKernel } from "../db/content-kernel.js";
import type { OpenSiteStoreOptional, OpenSiteStoreRequired, SiteStore } from "./site-store.js";

/** Host-owned operations; site-dir preserves the ordering of their effects. */
export interface InitSiteDeps {
  seedNewSiteOwner(required: { kernel: ContentKernel; seed: import("../db/sqlite/content-db.js").ContentDbSeedData; adminPassword: string }, optional?: Record<string, never>): Promise<void>;
  runBootDataRepairs(required: { kernel: ContentKernel }, optional?: Record<string, never>): Promise<void>;
  openSiteStore(required: OpenSiteStoreRequired, optional?: OpenSiteStoreOptional): Promise<SiteStore>;
  sealConnectionStringForNewSite(required: {
    siteDir: string; siteKeyId: string; connectionString: string;
  }, optional?: Record<string, never>): Promise<{ readonly sealer: SecretSealerPort }>;
}

export interface BootSiteDirDeps extends Pick<InitSiteDeps, "runBootDataRepairs" | "openSiteStore"> {
  /** Host opens and recovers interrupted snapshots before migration; caller owns the returned handle.
   * On failure the host closes its connections. This port must never migrate, seed or repair.
   */
  openRecoverableContentDb(required: { dbPath: string }, optional?: Record<string, never>): Promise<import("../db/sqlite/content-db.js").ContentDb>;
  normalizeSiteVaultAtBoot(required: {
    kernel: ContentKernel; workspaceId: string; siteDir: string; clock: Clock;
  }, optional?: Record<string, never>): Promise<unknown>;
}
