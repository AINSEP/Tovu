import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isTrashedThemePath } from "./file-identity-lock.js";
import { listThemeFiles, MAX_LISTED_FILES } from "./theme-file-listing.js";
import { originalSourceFor } from "./theme-original-source.js";
import type { DiscoveredTheme } from "./theme.js";

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([".html", ".liquid", ".js", ".mjs", ".cjs", ".json", ".css", ".svg"]);

/** True when the theme's stored original proves this script was added later. No original, no proof. */
export function isAddedScript(
  { deps, theme, scriptPath }: { deps: { themesDir: string; packageThemesDir?: string }; theme: DiscoveredTheme; scriptPath: string },
  _options: Record<string, never> = {},
): boolean {
  const original = originalSourceFor({ deps, theme });
  return original !== null && !existsSync(join(original.originalDir, scriptPath));
}

/**
 * The first theme source file that names a script, so removing it would break that file.
 * Matches the file name anywhere (tag, import or manifest), erring towards "referenced".
 * A listing that hit its cap cannot prove absence, so it also counts as referenced.
 * Page content outside the theme is not scanned; the removal stays restorable from the trash.
 * @complexity O(n + b) for n listed files and b source bytes.
 */
export function findScriptReference(
  { themeDir, themesRoot, scriptPath }: { themeDir: string; themesRoot: string; scriptPath: string },
  _options: Record<string, never> = {},
): string | null {
  const files = listThemeFiles({ themeDir, themesRoot });
  if (files.length >= MAX_LISTED_FILES) return "a theme too large to scan";
  const name = posix.basename(scriptPath);
  return files.find((file) =>
    file !== scriptPath
    && !isTrashedThemePath({ relativePath: file })
    && SOURCE_EXTENSIONS.has(posix.extname(file).toLowerCase())
    && readFileSync(join(themeDir, file), "utf8").includes(name)) ?? null;
}
