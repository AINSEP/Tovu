import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThemeManifest } from "./render-contract.js";
import { THEME_CATALOG_DIR } from "@jini-ai/cms/themes/layout";
import { loadTheme } from "./theme.js";
import { validateThemeFileWrite, writeThemeFile } from "./theme-file-writing.js";
import { readThemeFile, ThemePathError } from "./theme-files.js";
import { resolveThemeFileWriteScope } from "./theme-file-policy.js";
import { listThemeFilesForRestore } from "./theme-file-listing.js";


/**
 * Restore a BUILT theme's entire generated tree — every path {@link resolveThemeFileWriteScope}
 * classifies `generated-readonly` for this manifest — from its catalog original, as one operation.
 * Never partial: every existing generated file is removed first, then every catalog generated file is
 * recopied, so the live tree ends up an EXACT copy of the catalog's generated output rather than a
 * merge of old and new. The manifest keeps its live settings and adopts the restored output's
 * verified artifact hashes. Everything under `build.sourceDir` is untouched — this restores the region {@link resolveThemeFileWriteScope} already refuses to write, the other half
 * of ADR-020 §5's "restored atomically" (per-file reset still covers the source, unchanged).
 *
 * "One operation" here means indivisible from the CALLER's perspective — enumerate both sides fully
 * before mutating anything — not an OS-level transaction; a crash mid-restore can still leave a
 * partial tree, the same caveat every other multi-file write in this codebase already accepts.
 *
 * Reuses {@link listThemeFilesForRestore}'s walk for both sides (live and catalog) rather than a second directory
 * walker: `THEME_CATALOG_DIR`'s own layout mirrors a real themes root's `<tier>/<id>/` shape (see that
 * constant's doc), so `listThemeFilesForRestore({ themeDir: catalogDir, themesRoot: catalogRoot })` passes the
 * same recognized-root check a live theme's call does. Both inventories use the same
 * symlink-refusing walk as the file listing. The file listing's response limits do not apply to
 * the inventory of a complete release.
 *
 * @throws {ThemePathError} If this theme is not a compiled build (nothing to restore — every file
 * already resets per-file), or has no catalog original to restore from at all.
 * @complexity Two directory walks and sorts, plus one `rmSync`/`copyFileSync` per generated file.
 */
export function restoreBuiltThemeGeneratedTree(
  required: { themeDir: string; themesRoot: string; manifest: Pick<ThemeManifest, "id" | "tier" | "build" | "apiVersion"> },
  _optional: Record<string, never> = {}
): { restoredFiles: string[] } {
  const { themeDir } = required;
  const { catalogDir, liveGenerated, catalogGenerated, manifestWrite } = prepareBuiltThemeRestore(required);
  for (const relativePath of liveGenerated) {
    rmSync(join(themeDir, relativePath), { force: true });
  }
  for (const relativePath of catalogGenerated) {
    const dest = join(themeDir, relativePath);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(catalogDir, relativePath), dest);
  }

  if (manifestWrite) writeThemeFile(manifestWrite);
  return { restoredFiles: catalogGenerated };
}

/** Resolve and check both file sets before any generated file is removed. */
export function prepareBuiltThemeRestore(
  required: { themeDir: string; themesRoot: string; manifest: Pick<ThemeManifest, "id" | "tier" | "build" | "apiVersion"> },
  _optional = {},
) {
  const { themeDir, themesRoot, manifest } = required;
  if (manifest.build?.source !== "compiled") {
    throw new ThemePathError({ message: "this theme is not a built release; there is no generated tree to restore" });
  }

  const catalogDir = join(themesRoot, THEME_CATALOG_DIR, manifest.tier, manifest.id);
  if (!existsSync(catalogDir)) {
    throw new ThemePathError({ message: `theme '${manifest.id}' has no stored original, so its generated tree cannot be restored` });
  }

  const isGenerated = ({ relativePath }: { relativePath: string }, _optional = {}): boolean =>
    resolveThemeFileWriteScope({ manifest, relativePath }).kind === "generated-readonly";

  // Enumerate both sides fully before touching disk, so a read failure on either side aborts before
  // any file is removed.
  const liveGenerated = listThemeFilesForRestore({ themeDir, themesRoot }).filter((relativePath) => isGenerated({ relativePath }));
  const catalogRoot = join(themesRoot, THEME_CATALOG_DIR);
  const catalogGenerated = listThemeFilesForRestore({ themeDir: catalogDir, themesRoot: catalogRoot }).filter((relativePath) => isGenerated({ relativePath }));

  const manifestWrite = prepareRestoredArtifactManifest({ ...required, catalogDir });
  return { catalogDir, catalogRoot, liveGenerated, catalogGenerated, manifestWrite };
}

/** The stored original supplies the hashes and its own bytes must still pass the normal loader.
 * The live manifest owns the site's metadata and source layout. Only the artifact map is replaced. */
function prepareRestoredArtifactManifest(
  { themeDir, themesRoot, manifest, catalogDir }: Parameters<typeof restoreBuiltThemeGeneratedTree>[0] & { catalogDir: string },
  _optional = {},
) {
  const original = loadTheme({ themeDir: catalogDir, id: manifest.id, source: "built-in" }, { packageThemesDir: null });
  const artifactHashes = verifiedRestoredHashes({ original, manifest });
  if (!artifactHashes || JSON.stringify(manifest.build?.artifactHashes) === JSON.stringify(artifactHashes)) return undefined;
  const file = { themeDir, themesRoot, relativePath: "theme.json" };
  const current = JSON.parse(readThemeFile(file)) as { build: Record<string, unknown> };
  const content = `${JSON.stringify({ ...current, build: { ...current.build, artifactHashes } }, null, 2)}
`;
  const write = { ...file, content };
  validateThemeFileWrite(write);
  return write;
}

function verifiedRestoredHashes(
  { original, manifest }: { original: ReturnType<typeof loadTheme>; manifest: Parameters<typeof restoreBuiltThemeGeneratedTree>[0]["manifest"] },
  _optional = {},
): Readonly<Record<string, string>> | undefined {
  const build = original.manifest.build;
  const hashes = build?.artifactHashes;
  const originalHasHashes = Object.keys(hashes ?? {}).length > 0;
  const liveHasHashes = Object.keys(manifest.build?.artifactHashes ?? {}).length > 0;
  // Older copies with no recorded hashes on either side still support a file-only restore.
  if (!originalHasHashes && !liveHasHashes) return undefined;
  if (original.status !== "valid" || !sameCompiledLayout({ catalog: original.manifest, live: manifest })) {
    throw new ThemePathError({ message: "The stored original does not have a verified build with the same layout." });
  }
  return hashes;
}

function sameCompiledLayout(
  { catalog, live }: { catalog: ThemeManifest; live: Parameters<typeof restoreBuiltThemeGeneratedTree>[0]["manifest"] },
  _optional = {},
): boolean {
  return catalog.build?.source === "compiled" && catalog.build.sourceDir === live.build?.sourceDir &&
    catalog.apiVersion === live.apiVersion;
}
