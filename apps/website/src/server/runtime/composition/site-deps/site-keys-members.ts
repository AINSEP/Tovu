import { memberSqlDeps } from "#src/features/members/repo.sqlite";
import { SqlMemberRepo } from "@jini-ai/user-management/members/repo";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { EnvOrFileKeyring } from "#src/features/webhooks/keyring.env";
import { MembersSubscriberDirectory } from "@jini-ai/user-management/members/subscriber-directory";

import { createHookRegistry } from "@jini-ai/user-management/newsletter/hooks";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { siteKeyEnvOnlySources } from "#src/features/webhooks/site-key-read-bindings";
import type { SiteStore } from "../open-site-store.js";
import type { CreateSiteRouteDepsOverrides } from "./overrides.js";
import { resolveSiteDirForDatabase } from "#src/platform/site-dir/site-databases";
import { resolveSiteKeyId, siteKeySources } from "#src/features/webhooks/site-key-read-bindings";
import { homedir } from "node:os";

interface ComposeSiteKeysMembersRequired {
  dbPath: string;
  overrides: Partial<CreateSiteRouteDepsOverrides>;
  kernel: SiteStore["content"];
}

/** Resolve the served site's key candidates and retain its root for vault contribution discovery.
 * @complexity O(1), one site-metadata read; never reads or creates key material. */
function compositionSiteKeySources({ dbPath, runtimeMode, siteBinding }: {
  dbPath: string; runtimeMode: ReturnType<typeof resolveRuntimeMode>; siteBinding: CreateSiteRouteDepsOverrides["siteBinding"] | undefined;
}, _options = {}) {
  // Site-key plan §A3a: key identity comes from the site's root, even when its database
  // lives elsewhere. An in-memory boot has no per-site key candidate.
  const siteDirForKeyring = dbPath !== ":memory:" ? resolveSiteDirForDatabase({ dbPath, siteDir: siteBinding?.dir }) : undefined;
  const siteKeyIdForKeyring = siteDirForKeyring ? resolveSiteKeyId({ siteDir: siteDirForKeyring }) : undefined;
  const sources = siteKeySources({
    mode: runtimeMode,
    env: process.env,
    home: homedir(),
    cwd: process.cwd(),
    siteKeyId: siteKeyIdForKeyring,
  });
  return { siteDirForKeyring, sources };
}

export function composeSiteKeysMembers(required: ComposeSiteKeysMembersRequired, _optional = {}) {
  const { dbPath, overrides, kernel } = required;

  const runtimeMode = resolveRuntimeMode();

  const { siteDirForKeyring, sources: siteKeySourcesList } = compositionSiteKeySources({ dbPath, runtimeMode, siteBinding: overrides.siteBinding });

  // SPEC-011/ADR-030: the directory reads the same member rows exposed by this composition.
  const memberRepo = new SqlMemberRepo(memberSqlDeps({ store: kernel }));
  // Production signing must remain env-only: a source list must not accidentally add a volume
  // fallback for newsletter/webhook signing. Locally it uses the site's usual ordered sources.
  // Every keyring is read-only, so an anonymous unsubscribe request can never mint a site key.
  // Keep the source policy as a flat local next to this reader; the integration tests exercise it.
  const newsletterKeyringSources = runtimeMode !== "production" ? siteKeySourcesList : siteKeyEnvOnlySources({});
  const newsletterKeyring = new EnvOrFileKeyring({
    sources: newsletterKeyringSources,
  });
  // Deliverability, pending purpose-specific consent and bounded batch lookup policy live
  // with @jini-ai/user-management/members/subscriber-directory (ADR-030/ADR-034).
  const newsletterSubscriberDirectory = new MembersSubscriberDirectory({ members: memberRepo });
  const newsletterHooks = createHookRegistry();

  // ADR-058, owner-approved 2026-09-09 durability change: assistant credentials may read
  // the ordered env/file sources in both modes. Keyrings never mint; creation belongs
  // to ensureSiteKey or the attended Secrets Generate action. Unlike signing above,
  // credentials may use a durable file. Accepted cost: a volume backup can hold both
  // ciphertext and its key (Security durability report, 2026-09-09).
  const siteAssistantSecretKeyring = new EnvOrFileKeyring({
    sources: siteKeySourcesList,
  });
  const siteAssistantSecretSealer = new AesGcmSecretSealer({ keyring: siteAssistantSecretKeyring });
  return { runtimeMode, siteDirForKeyring, memberRepo, newsletterKeyring, newsletterSubscriberDirectory, newsletterHooks, siteAssistantSecretKeyring, siteAssistantSecretSealer };
}
