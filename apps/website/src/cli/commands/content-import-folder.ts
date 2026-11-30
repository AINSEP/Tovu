import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { computeBlobStorageKey, MAX_DOCUMENT_BYTES } from "@jini-ai/cms/media";
import { validateBundleBody } from "@jini-ai/cms/admin-http/routes/publish-content/bundle-create";
import type { PublishContentExportEnvelope } from "@jini-ai/cms/publish/content/export-bundle";
import type { PeerPushSources } from "@jini-ai/cms/publish/content/peer-transport";
import { PUBLISH_CONTENT_BUNDLE_MAX_BODY_BYTES, type PackedEntity } from "@jini-ai/cms/publish/transfer";
import { bytesMatchSha256, isValidSha256Hex, PUBLISH_CONTENT_BLOB_PROBE_MAX_SHAS } from "@jini-ai/cms/publish/transfer/blob-staging";
import { ValidationError } from "#src/platform/site-dir/index";

/** Read only the fixed layout written by `content export`, never paths carried by entity state. */
async function readExportFile({ root, relative, maxBytes, label }: {
  root: string; relative: string; maxBytes: number; label: string;
}, _optional = {}): Promise<Buffer> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const target = path.join(root, relative);
    if (await realpath(target) !== target) {
      throw new ValidationError({ message: `content import-plan: linked or outside export ${label} is refused.` });
    }
    // NONBLOCK avoids waiting on a FIFO; NOFOLLOW also rejects a replaced final symlink.
    file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile()) throw new ValidationError({ message: `content import-plan: export ${label} must be a regular file.` });
    if (stat.size > maxBytes) throw new ValidationError({ message: `content import-plan: export ${label} is too large (limit ${maxBytes} bytes).` });
    // One extra byte detects growth without letting readFile allocate beyond the agreed bound.
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const result = await file.read(bytes, count, bytes.length - count, count);
      if (result.bytesRead === 0) break;
      count += result.bytesRead;
    }
    if (count !== stat.size) throw new ValidationError({ message: `content import-plan: export ${label} changed while being read. Try again from a completed export.` });
    return bytes.subarray(0, count);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError({ message: `content import-plan: cannot read export ${label}. Choose a complete, readable content export folder.` });
  } finally { await file?.close(); }
}

/** File-layout checks supplement the shared envelope validator; the destination owns entity semantics. */
function folderEnvelope({ raw }: { raw: unknown }, _optional = {}): PublishContentExportEnvelope {
  const validated = validateBundleBody({ rawBody: raw });
  if ("error" in validated) throw new ValidationError({ message: `content import-plan: invalid bundle.json: ${validated.error}.` });
  const manifest = new Set(validated.blobManifest);
  if ([...manifest].some(value => !isValidSha256Hex({ value }))) {
    throw new ValidationError({ message: "content import-plan: bundle.json contains an invalid blob manifest hash." });
  }
  // The shared push driver sends one probe. Refuse before I/O rather than stage a partial folder.
  if (manifest.size > PUBLISH_CONTENT_BLOB_PROBE_MAX_SHAS) {
    throw new ValidationError({ message: `content import-plan: bundle.json exceeds the shared blob probe limit of ${PUBLISH_CONTENT_BLOB_PROBE_MAX_SHAS}. This folder needs a destination transfer with batched probes.` });
  }
  for (const entity of validated.entities) {
    if (!Array.isArray(entity.requiredBlobs) || entity.requiredBlobs.some(value => typeof value !== "string" || !manifest.has(value))) {
      throw new ValidationError({ message: "content import-plan: bundle.json has invalid or omitted required blob manifest entries." });
    }
  }
  // As with peer export reads, opaque entity state is validated by the existing destination planner.
  return { ...validated, sourceLabel: validated.sourceLabel ?? "Content export", blobManifest: [...manifest],
    entities: validated.entities as unknown as PackedEntity[], skipped: [] };
}

/** The workspace is a fixed artifact layout value, independent of either site's workspace ID. */
function exportStorageKey({ sha256 }: { sha256: string }, _optional = {}): string {
  return computeBlobStorageKey({ workspaceId: "content-export", sha256 });
}

async function readExportBlob({ root, sha256 }: { root: string; sha256: string }, _optional = {}): Promise<Buffer> {
  const bytes = await readExportFile({ root, relative: exportStorageKey({ sha256 }), maxBytes: MAX_DOCUMENT_BYTES, label: `blob ${sha256}` });
  if (!bytesMatchSha256({ bytes, claimedSha256: sha256 })) {
    throw new ValidationError({ message: `content import-plan: export blob ${sha256} does not match its manifest hash. Restore the original export bytes and try again.` });
  }
  return bytes;
}

/** Preflight every blob before credentials/network, then verify again on each actual upload read. */
export async function loadContentExportFolder({ from }: { from: string }, _optional = {}): Promise<{
  bundle: PublishContentExportEnvelope; sources: PeerPushSources;
}> {
  let root: string;
  try { root = await realpath(path.resolve(from)); }
  catch { throw new ValidationError({ message: "content import-plan: cannot read the export folder. Choose the directory containing bundle.json." }); }
  const bytes = await readExportFile({ root, relative: "bundle.json", maxBytes: PUBLISH_CONTENT_BUNDLE_MAX_BODY_BYTES, label: "bundle.json" });
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString("utf8")); }
  catch { throw new ValidationError({ message: "content import-plan: bundle.json must contain a Publish Content JSON envelope." }); }
  const bundle = folderEnvelope({ raw });
  const hashes = new Set(bundle.blobManifest);
  for (const sha256 of hashes) await readExportBlob({ root, sha256 });
  return { bundle, sources: { computeStorageKey: exportStorageKey, blobSource: {
    exists: async ({ sha256 }) => hashes.has(sha256),
    get: async ({ sha256 }) => {
      if (!hashes.has(sha256)) throw new ValidationError({ message: "content import-plan: requested blob is outside the export manifest." });
      return readExportBlob({ root, sha256 });
    },
  } } };
}
