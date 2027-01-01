import { readSiteCopyId } from "@jini-ai/devops/backup/site/share-preparation";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { createNodeAtomicFilesystem, withFileLock, writeFileAtomic, writeJsonFileAtomic } from "@jini-ai/platform/fs";
import { ValidationError } from "./errors.js";
import { SITE_META_FILENAME } from "./site-storage.js";

export function sharedSiteId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)) {
    throw new ValidationError({ message: "The shared website ID is damaged. Check the site and export it again." });
  }
  return value;
}

/** Old exports already have an engine identity. Never allocate a competing lineage. */
export async function existingCopyId(directory: string, marker?: string): Promise<string | undefined> {
  const id = await readSiteCopyId({ directory });
  if (id && marker && marker !== id) throw new ValidationError({ message: "The website IDs disagree. Check the site before exporting again." });
  return sharedSiteId(marker) ?? id;
}

/** Seed the engine sidecar from a new marker, or adopt an older export's identity. */
export async function ensureSharedSiteId(dir: string): Promise<string | undefined> {
  const filePath = join(dir, SITE_META_FILENAME);
  if (!fs.existsSync(filePath)) return undefined;
  return withFileLock({ lockPath: filePath + ".shared.lock", run: async () => {
    const data = exportMarker(filePath);
    if (!data) return undefined;
    const id = await existingCopyId(dir, data.sharedSiteId) ?? randomUUID();
    const filesystem = createNodeAtomicFilesystem({}, {});
    if (!await readSiteCopyId({ directory: dir })) {
      writeFileAtomic({ filePath: join(dir, ".site-copy-id"), content: id, fs: filesystem }, { refuseSymlink: true });
    }
    if (!data.sharedSiteId) writeJsonFileAtomic({ filePath, data: { ...data, sharedSiteId: id }, fs: filesystem }, { refuseSymlink: true });
    return id;
  } }, { timeoutMs: 5000, pollMs: 20 });
}

/** Leave invalid or oversized settings untouched for the share reader's existing refusals. */
function exportMarker(filePath: string) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return undefined;
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
