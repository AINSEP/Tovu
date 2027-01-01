/**
 * @file Where an admin Sites card's preview image lives on disk. The file handling is
 * `platform/site-previews`, shared with the desktop app; this keeps the server's folder and naming.
 *
 * Keyed by the site's FOLDER NAME rather than the desktop's directory digest: on the server the
 * folder name is already every site's identity (every Sites write takes it), and the same bound
 * the Sites routes enforce (`SITE_NAME_PATTERN`, at most 100 characters) keeps it a safe path
 * segment, so it cannot climb out of {@link root}.
 *
 * Stored under `sites/.tovu/site-previews/` — the switcher base's gitignored sibling of every site
 * folder (`.gitignore`'s `sites/.tovu/`), so a capture never shows up in `git status` the way a
 * file inside the tracked `sites/<name>/` would.
 */
import path from "node:path";
import { SITE_NAME_PATTERN } from "#src/platform/site-dir/index";
import { createPreviewFiles, type PreviewFs } from "#src/platform/site-previews/index";
import type { SiteBinding } from "@jini-ai/core/contracts/site/platform-site-dir";

/** JPEG: a 640px screenshot is ~40 KB here against ~300 KB as PNG, and it is only a thumbnail. */
export const SITE_PREVIEW_CONTENT_TYPE = "image/jpeg";
const EXTENSION = ".jpg";

export interface SitePreviewStore {
  /** The capture's mtime in ms, or `null` when there is none or `name` is not a site folder name. */
  version(required: { name: string }, optional?: {}): number | null;
  read(required: { name: string }, optional?: {}): Buffer | null;
  /** @returns the new version token, or `null` when the write failed. */
  write(required: { name: string; bytes: Buffer }, optional?: {}): number | null;
}

/**
 * The preview directory for a switcher-compatible binding (`sites/<name>/` under a switcher base),
 * else `null`: an install-dir boot has no `sites/.tovu/` of its own to write into.
 * @complexity O(n) in the path length.
 */
export function sitePreviewRoot({ binding }: { binding: Pick<SiteBinding, "dir" | "switcherCompatible"> }, _optional = {}): string | null {
  return binding.switcherCompatible ? path.join(path.dirname(binding.dir), ".tovu", "site-previews") : null;
}

/**
 * A filesystem-backed {@link SitePreviewStore} rooted at `root`.
 * @complexity Each call O(1) syscalls; `read`/`write` O(n) in the image size.
 */
export function createSitePreviewStore({ root }: { root: string }, { fs }: { fs?: PreviewFs } = {}): SitePreviewStore {
  const files = createPreviewFiles({ directory: root, extension: EXTENSION }, fs ? { fs } : {});
  /** False for anything that is not a valid site folder name — never a path built from it. */
  const valid = ({ name }: { name: string }) => name.length >= 1 && name.length <= 100 && SITE_NAME_PATTERN.test(name);
  return {
    version: ({ name }) => valid({ name }) ? files.version({ stem: name }) : null,
    read: ({ name }) => valid({ name }) ? files.read({ stem: name }) : null,
    write: ({ name, bytes }) => valid({ name }) ? files.write({ stem: name, bytes }) : null,
  };
}
