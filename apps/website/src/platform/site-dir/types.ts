import type { PostRecord } from "@jini-ai/cms/posts/post";
import type { PresentationSettingsRecord } from "@jini-ai/cms/presentation";
import type { WorkspaceRecord } from "@jini-ai/cms/workspace";

/**
 * @file SPEC-003 — install-dir compatibility-surface schemas (state.spec.md §2).
 *
 * Purpose:
 * Single source of truth for the two install-dir JSON file shapes (`ConfigJson`,
 * `SiteMetaJson`) and the starter template's data shapes (`TemplateJson`,
 * `TemplateSeedContent`). These are additive-only compatibility surfaces shared with the
 * future desktop host (ADR-011/ADR-012) — see api.spec.md §7.
 *
 * Architectural role:
 * Type-only module; no runtime logic, no imports beyond other type-only modules.
 */

/** `config.json` — static site identity (state.spec.md §2). Never written by `serve`. */
export interface ConfigJson {
  /** Required, 1..200 chars after trim (behavior.spec.md §4). */
  name: string;
  /** Optional; informational until a routing/deploy spec consumes it. */
  domain: string | null;
  /** Optional; 2nd in `serve`'s port precedence (BR-02). */
  port: number | null;
  /**
   * Optional IANA zone detected where the site was created (Bug D); the fallback for the
   * `core.site.timezone` setting. Older sites without it use the rendering server's local timezone.
   */
  timezone?: string;
}

/** `.site-meta.json` — provenance + compatibility stamp; presence is init's commit marker (INV-02). */
export interface SiteMetaJson {
  /** Shared across imports. Independent of the local folder and sealed keys. */
  sharedSiteId?: string;
  /** Generated at init; host-level identity distinct from `workspaceId` (OQ-04). */
  siteId: string;
  /** `"starter"` in v1. */
  templateId: string;
  /** Semver, read from `template.json` at init time. */
  templateVersion: string;
  /** Latest applied migration INDEX; monotonically non-decreasing (INV-05). */
  schemaVersion: number;
  /** Latest applied migration TAG/hash — identity, for divergence detection (REQ-05, RT-005). */
  schemaTag: string;
  createdAt: string;
  /**
   * Site-key plan (`ADS-memory/.local-artifacts/plan-site-key-2026-09-24.md`) §A.1/A.4: names this
   * site's own `~/.tovu/site-keys/<siteKeyId>.hex`. Optional so a pre-A4 site (or any `.site-meta.json`
   * written before this field existed) still parses — `site-key-sources.ts`'s `resolveSiteKeyId`
   * falls back to `siteId` when this is absent. `initSite` writes it equal to the fresh `siteId` for
   * every new site (§A4); `duplicateSite` carries the SOURCE's own `siteKeyId ?? siteId` forward so a
   * copy shares the source's key and its sealed rows stay decryptable.
   */
  siteKeyId?: string;
  /**
   * Site-key plan §A.2/§A.4: a 12-hex truncated SHA-256 fingerprint of the site key currently in
   * the per-site file, stamped by `ensureSiteKey` the first time it settles on one (never
   * overwritten once present — see that function's own `mismatch` outcome). Lets a LATER
   * substitution of the physical key file be detected before any decrypt fails on it.
   */
  siteKeyFingerprint?: string;
  /**
   * Which database engine holds this site's content and AI chat (R1 plan §0, ADR-067). Absent means
   * `{ kind: "sqlite" }`, so every site written before this field existed boots unchanged. Read
   * through `resolveSiteStorage` (`site-storage.ts`), never directly.
   */
  storage?: SiteStorage;
}

/**
 * A site's storage choice. The journal (`ops/database-journal.db`) is SQLite on every kind.
 *
 * - `sqlite`: `content.db` + `chat.db` in the site folder (the default).
 * - `pglite`: one embedded Postgres data dir, `<site>/pglite/`, owned by the site's API process.
 * - `postgres`: an external server. The connection string is never written here (owner decision O3):
 *   `"site"` = sealed with the site key in the site folder; `{ env }` = read from that variable.
 */
export type SiteStorage =
  | { kind: "sqlite" }
  | { kind: "pglite" }
  | { kind: "postgres"; secretRef: "site" | { env: string } };

/** `templates/<id>/template.json` — repo data, read-only at runtime (INV-03). */
export interface TemplateJson {
  id: string;
  version: string;
  name: string;
  defaultConfig: {
    name: string | null;
    port: number | null;
  };
}

/** `templates/<id>/seed-content.json`'s on-disk shape — declarative, no code (state.spec.md §2). */
export interface TemplateSeedContent {
  workspace: WorkspaceRecord;
  entries: PostRecord[];
  presentation: PresentationSettingsRecord;
}
