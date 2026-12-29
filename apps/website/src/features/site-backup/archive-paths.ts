import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { SHARED_PLUGIN_MEMORY } from "@jini-ai/devops/backup/site/share-file-policy";
import { validateSharePath } from "./share-file-policy.js";

/**
 * Archive folder for the site's theme overrides. A theme id cannot hold `_` (`__originals__` relies on
 * the same rule), so a theme named `overrides` keeps `themes/overrides/` and never meets this namespace.
 */
/** The code unit every override file belongs to, on both the archive and the staged side. */
export const OVERRIDES_UNIT = "themes/__overrides__";
const OVERRIDES_ARCHIVE_PREFIX = `${OVERRIDES_UNIT}/`;

/** Pure ZIP-only mapping. The repository collector and Git backup retain their runtime layout. */
export function runtimeToArchivePath(required: { path: string }, _optional = {}): string | null {
  const file = required.path;
  if (/^themes\/(?:README\.md|\.preview-refresh\.json)$/.test(file)) return null;
  if (/^agent-plugins\/ws\/[^/]+\/(?:activations|bundled-digests)\.json$/.test(file)) return null;
  const original = /^themes\/__original-themes__\/[^/]+\/([^/]+)\/(.+)$/.exec(file);
  if (original) return `themes/__originals__/${original[1]}/${original[2]}`;
  const theme = /^themes\/(?:static|declarative|code)\/([^/]+)\/(.+)$/.exec(file);
  if (theme) return `themes/${theme[1]}/${theme[2]}`;
  if (file.startsWith("overrides/")) return OVERRIDES_ARCHIVE_PREFIX + file.slice("overrides/".length);
  // Skills live per workspace (`skills/ws/<ws>/<skill>`); the archive keeps only the skill folder.
  const skill = /^skills\/ws\/[^/]+\/(.+)$/.exec(file);
  if (skill) return "skills/" + skill[1];
  return pluginArchivePath({ path: file });
}

const AGENT_PLUGIN_FILE = new RegExp(String.raw`^agent-plugins\/ws\/[^/]+\/([^/]+)\/(?:package\/sha256\/[a-f0-9]{64}|(${SHARED_PLUGIN_MEMORY}))\/(.+)$`);

function pluginArchivePath({ path: file }: { path: string }, _optional = {}): string {
  const agent = AGENT_PLUGIN_FILE.exec(file);
  if (agent) return `agent-plugins/${agent[1]}/${agent[2] ?? "package"}/${agent[3]}`;
  // A site plugin file is already walked as its archive path, `plugins/<id>/package/...` (sources.ts walkSitePlugins).
  if (file.startsWith("agent-plugins/")) throw new SiteShareRefusal({ code: "UNSUPPORTED_PLUGIN", message: `Cannot flatten plugin path '${file}'. Update its installed layout before export.` });
  return file;
}

// Every file of a theme asks for its tier; say why only once per archive.
const quarantineReported = new WeakMap<ReadonlyMap<string, Buffer>, Set<string>>();

function reportQuarantine({ files, theme, error }: { files: ReadonlyMap<string, Buffer>; theme: string; error: unknown }, _optional = {}): void {
  const reported = quarantineReported.get(files) ?? new Set<string>();
  quarantineReported.set(files, reported);
  if (reported.has(theme)) return;
  reported.add(theme);
  console.warn(`[site-backup] Theme '${theme.split("/").at(-1)}' goes to quarantine: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
}

/** Restore a theme's tier from its own manifest; unknown/executable trees remain quarantine candidates. */
export function archiveToRuntimePath(required: { path: string; files: ReadonlyMap<string, Buffer> }, _optional = {}): string {
  const file = required.path;
  if (file.startsWith(OVERRIDES_ARCHIVE_PREFIX)) return "overrides/" + file.slice(OVERRIDES_ARCHIVE_PREFIX.length);
  const theme = /^themes\/(?:(__originals__)\/)?([^/]+)\/(.+)$/.exec(file);
  if (!theme) return file;
  const prefix = theme[1] ? "themes/__originals__/" : "themes/";
  let tier = "untrusted";
  try {
    const bytes = required.files.get(`${prefix}${theme[2]}/theme.json`);
    if (bytes === undefined) throw new Error("Archived theme has no manifest");
    const manifest = JSON.parse(bytes.toString("utf8"));
    if (!["static", "declarative", "code"].includes(manifest.tier)) throw new Error("Archived theme manifest names no known tier");
    tier = manifest.tier;
  } catch (error) {
    // A malformed/missing manifest preserves the whole theme in quarantine.
    reportQuarantine({ files: required.files, theme: prefix + theme[2], error });
  }
  const result = `themes/${theme[1] ? "__original-themes__/" : ""}${tier}/${theme[2]}/${theme[3]}`;
  validateSharePath({ path: result });
  return result;
}

/** Unit that must stay off when any of its bytes were edited; originals share the live theme's identity. */
export function archiveCodeUnit(required: { path: string }, _optional = {}): string | undefined {
  const theme = /^themes\/(?:__originals__\/)?([^/]+)\//.exec(required.path);
  if (theme) return "themes/" + theme[1];
  return /^(skills\/[^/]+|agent-plugins\/[^/]+|plugins\/[^/]+)\//.exec(required.path)?.[1];
}

/** Map an agent package to the scanner's runtime-shaped root, retaining its source-build digest.
 * Only an AGENT package needs this mapping; site plugin archive paths already match their runtime
 * layout. Content scans only warn. Exact local file hashes independently determine execution trust. */
export function archiveSecretScanPath(required: { path: string; plugins: readonly import("@jini-ai/devops/backup/site/archive-manifest").ArchivePlugin[] }, _optional = {}): string {
  const match = /^agent-plugins\/([^/]+)\/package\/(.+)$/.exec(required.path);
  if (!match) return required.path;
  const plugin = required.plugins.find(plugin => plugin.kind === "agent" && plugin.id === match[1]);
  return `agent-plugins/ws/archive/${match[1]}/package/sha256/${plugin?.digest ?? "0".repeat(64)}/${match[2]}`;
}

const UNIT_LABELS: Record<string, string> = { themes: "Theme", "agent-plugins": "Agent plugin", plugins: "Plugin", skills: "Skill" };
function unitLabel({ unit }: { unit: string }, _optional: Record<string, never> = {}): string {
  const parts = unit.split("/");
  return `${UNIT_LABELS[parts[0]!] ?? "Extension"} '${parts.at(-1)}'`;
}

/** One warning per edited unit; multiple edited files must not duplicate notices. */
export function editedArchiveWarnings(required: { units: Iterable<string> }, _optional = {}): string[] {
  return [...new Set(required.units)].sort().map(unit => `${unitLabel({ unit })} was edited. It was imported and kept switched off.`);
}

/** One warning per unit this install does not recognise as its own code, so it landed switched off. */
export function keptOffArchiveWarnings(required: { units: Iterable<string> }, _optional = {}): string[] {
  return [...new Set(required.units)].sort().map(unit => unit === OVERRIDES_UNIT
    ? "Theme overrides aren't code this Tovu recognises. They were imported and kept switched off."
    : `${unitLabel({ unit })} isn't code this Tovu recognises. It was imported and kept switched off.`);
}
