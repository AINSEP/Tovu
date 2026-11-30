import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import fs from "node:fs";
import path from "node:path";

import { SiteDirInvalidError } from "./errors.js";
import { parseSiteStorage } from "./site-storage.js";
import type { ConfigJson, SiteMetaJson } from "./types.js";

/**
 * @file SPEC-003 C-004 — `readSiteDir`, `serve`'s first validation gate (BR-05 steps 1-2).
 *
 * Purpose:
 * Parse and validate `config.json` + `.site-meta.json`, independent of CLI dispatch, so
 * `boot-site-dir.ts` and any future non-CLI caller (the desktop host, ADR-011) share one
 * validator.
 *
 * Architectural role:
 * `site-dir` domain logic. Pure read (fs read only, no write) — no imports from `cli/**` or
 * `express`.
 */

/** behavior.spec.md §4 — a corruption guard: neither file may exceed this size. */
const MAX_FILE_SIZE_BYTES = 64 * 1024;

export interface ReadSiteDirRequired {
  dir: string;
}

export interface ReadSiteDirResult {
  config: ConfigJson;
  meta: SiteMetaJson;
}

/** Read and JSON-parse `fileName` under `dir`, enforcing the 64 KiB corruption-guard size limit. */
function readJsonFile({ dir, fileName }: { dir: string; fileName: string }, _optional = {}): unknown {
  const filePath = path.join(dir, fileName);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new SiteDirInvalidError({ message: `${fileName} is missing at ${dir}` });
  }
  if (!stat.isFile()) {
    throw new SiteDirInvalidError({ message: `${fileName} at ${dir} is not a regular file` });
  }
  if (stat.size > MAX_FILE_SIZE_BYTES) {
    throw new SiteDirInvalidError({ message: `${fileName} exceeds the 64 KiB size limit (corruption guard)` });
  }

  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch {
    // V8's SyntaxError can quote private file bytes (including a symlink target's contents).
    // Keep the failing site file and error kind, without retaining that message or its cause.
    throw new SiteDirInvalidError({ message: `${fileName} is not valid JSON (SyntaxError; file contents redacted)` });
  }
}

/** state.spec.md §2: `config.json.name` is required, 1..200 chars after trim. */
function validatedConfigName({ candidate }: { candidate: Partial<ConfigJson> | null }, _optional = {}): string {
  const name = typeof candidate?.name === "string" ? candidate.name.trim() : "";
  if (name.length === 0 || name.length > 200) {
    throw new SiteDirInvalidError({ message: "config.json.name must be 1..200 chars after trim" });
  }
  return name;
}

function validateConfig({ parsed }: { parsed: unknown }, _optional = {}): ConfigJson {
  const candidate = parsed as Partial<ConfigJson> | null;
  const name = validatedConfigName({ candidate });
  return {
    name,
    domain: candidate?.domain ?? null,
    port: candidate?.port ?? null,
    ...(typeof candidate?.timezone === "string" ? { timezone: candidate.timezone } : {}),
  };
}

/**
 * Parse + validate `config.json` alone — {@link readSiteDir}'s first half, for a caller that needs
 * the site's identity but not its schema stamp (SPEC-050 REQ-13's live display name).
 *
 * @throws {SiteDirInvalidError} naming `config.json` — missing, not a file, oversized, unparseable
 *   JSON, or an invalid `name`.
 * @complexity O(1) — one small, bounded-size file read.
 */
export function readSiteConfig(required: ReadSiteDirRequired, _optional: Record<string, never> = {}): ConfigJson {
  return validateConfig({ parsed: readJsonFile({ dir: required.dir, fileName: "config.json" }) });
}

/**
 * Parse + validate an install dir's `config.json` and `.site-meta.json` for `serve`.
 *
 * @param required.dir - the install dir path (already resolved by the caller).
 * @returns `{ config, meta }`, content-equal to the on-disk files.
 * @throws {SiteDirInvalidError} naming the failing file and reason — missing, not a file,
 *   oversized (behavior.spec.md §4), unparseable JSON (EC-03), an invalid `config.json.name`, or an
 *   invalid `.site-meta.json` `storage` (an absent one is SQLite; see `site-storage.ts`).
 * @complexity O(1) — two small, bounded-size file reads; no directory scan.
 * @overallScore 100
 */
export function readSiteDir(required: ReadSiteDirRequired, _optional: Record<string, never> = {}): ReadSiteDirResult {
  const { dir } = required;
  const config = readSiteConfig({ dir });
  const meta = validateMeta({ parsed: readJsonFile({ dir, fileName: ".site-meta.json" }) });
  parseSiteStorage({ value: meta.storage });
  return { config, meta };
}

/** The commit marker must carry a usable identity and migration stamp, not merely valid JSON. */
function validateMeta({ parsed }: { parsed: unknown }, _optional = {}): SiteMetaJson {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SiteDirInvalidError({ message: ".site-meta.json must be an object" });
  }
  const meta = parsed as Record<string, unknown>;
  for (const field of ["siteId", "templateId", "templateVersion", "schemaTag", "createdAt"] as const) {
    if (typeof meta[field] !== "string" || meta[field].trim() === "") {
      throw new SiteDirInvalidError({ message: `.site-meta.json.${field} must be a non-empty string` });
    }
  }
  validateMetaSchemaVersion(meta);
  return parsed as SiteMetaJson;
}

function validateMetaSchemaVersion(meta: Record<string, unknown>): void {
  if (typeof meta.schemaVersion !== "number" || !Number.isSafeInteger(meta.schemaVersion) || meta.schemaVersion < 0) {
    throw new SiteDirInvalidError({ message: ".site-meta.json.schemaVersion must be a non-negative integer" });
  }
}

/** A site directory's display name, read live. See {@link createLiveSiteDisplayName}. */
export interface LiveSiteDisplayName {
  read(): string | undefined;
}

/**
 * SPEC-050 REQ-13: `dir`'s `config.json` `name`, re-read on every `read()`, so renaming a running
 * site shows on its next render with no restart.
 *
 * - Also reads once when created, so the floor is the name the site booted with.
 * - A read that fails returns the last valid name and never throws. Failures include a file that is
 *   missing, torn mid-write by a non-atomic editor, oversized, or carries an invalid name, and a
 *   rename racing the read on Windows. One bad read must not flip the title to a fallback that a
 *   CDN then caches for minutes.
 * - `undefined` until `dir` has held a valid `config.json`.
 *
 * Deliberately no stat/mtime cache: two same-size edits inside one mtime tick (1 s on HFS+, 2 s on
 * FAT) look identical to `stat`, which would hide the second rename until some later edit. Measured
 * 2026-09-14, a full read of this bounded file costs ~49 us against ~7 us for a stat, and only a
 * workspace whose title is its display name pays it.
 *
 * @complexity O(1) per read — one small, bounded-size file read.
 */
export function createLiveSiteDisplayName(required: ReadSiteDirRequired, _optional: Record<string, never> = {}): LiveSiteDisplayName {
  let lastValidName = readValidName({ required, fallback: undefined });
  return {
    read() {
      lastValidName = readValidName({ required, fallback: lastValidName });
      return lastValidName;
    },
  };
}

/**
 * Bug D: `dir`'s `config.json` `timezone` (the zone detected at creation), re-read on every `read()`
 * like the display name. `undefined` when there is none or the file cannot be read; never throws.
 * Validity is the resolver's concern (`@jini-ai/cms/settings/site/site-timezone`).
 * @complexity O(1) per read — one small, bounded-size file read.
 */
export function createSiteCreationTimeZone(required: ReadSiteDirRequired, _optional: Record<string, never> = {}): { read(): string | undefined } {
  return {
    read() {
      return orFallbackSync({ work: () => readSiteConfig(required).timezone, fallback: undefined, step: "Read site time zone" });
    },
  };
}

/** `config.json`'s current valid name, else `fallback`. Never throws. */
function readValidName({ required, fallback }: { required: ReadSiteDirRequired; fallback: string | undefined }, _optional = {}): string | undefined {
  return orFallbackSync({ work: () => readSiteConfig(required).name, fallback, step: "Read site display name" });
}
