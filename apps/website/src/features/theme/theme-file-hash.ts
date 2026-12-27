import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { ToolInputError } from "@jini-ai/core";
import { resolveThemeFilePath } from "./theme-files.js";

/** Which file is meant, in the shape the theme file readers and writers already take. */
type ThemeFileTarget = { themeDir: string; themesRoot: string; relativePath: string };

/**
 * The version of a theme file as the assistant sees it: a sha256 of its bytes on disk.
 * @returns The hex digest, or null when there is no regular file at that path.
 * @throws {ThemePathError} When the path leaves the theme's folder.
 * @complexity O(s) in the file size.
 */
export function themeFileHash(required: ThemeFileTarget, _optional: Record<string, never> = {}): string | null {
  const target = resolveThemeFilePath(required);
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) return null;
  return createHash("sha256").update(readFileSync(target)).digest("hex");
}

/**
 * Refuses a whole-file write made from an out-of-date read, so it cannot replace a newer save.
 * No hash means the caller did not ask for the check. Call it with no `await` before the write.
 * @throws {ToolInputError} When the file is no longer the one that was read.
 */
export function assertThemeFileUnchanged(
  required: ThemeFileTarget,
  { expectedHash }: { expectedHash?: string } = {}
): void {
  if (expectedHash === undefined || themeFileHash(required) === expectedHash) return;
  throw new ToolInputError({
    message: `'${required.relativePath}' changed since you read it, so nothing was written. ` +
      "Read the file again with theme_read_file, redo your change on what it says now, and write it with the new contentHash.",
  });
}
