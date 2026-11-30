import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeBlobStorageKey } from "@jini-ai/cms/media";
import { LocalFsBlobStore } from "@jini-ai/cms/media/node";
import type { PeerHttpClient } from "@jini-ai/cms/publish/content/peer-transport";
import { pullBlobsFromPeer, pullBundleFromPeer } from "#src/features/publish-content/peer-transport-binding";
import { createDefaultHttpClient } from "#src/platform/http/client";
import { createPublishContentPeerEgressPolicy } from "#src/platform/http/egress-policies";
import { ValidationError } from "#src/platform/site-dir/index";
import { contentExportCredential, contentExportServer } from "./content-export-input.js";

// The export store is portable: neither a remote workspace nor a credential becomes a disk path.
const EXPORT_WORKSPACE = "content-export";
type Envelope = Awaited<ReturnType<typeof pullBundleFromPeer>>;
type Peer = Parameters<typeof pullBundleFromPeer>[0];

/** Bind the existing guarded transport to the operator's explicit origin, without redirects. */
function exportHttpClient({ server }: { server: URL }, _optional = {}): PeerHttpClient {
  return createDefaultHttpClient({ policy: {
    ...createPublishContentPeerEgressPolicy([]),
    allowedSchemes: [server.protocol.slice(0, -1)],
    // This is an operator-invoked CLI, so the explicit loopback origin is its local capability.
    loopbackOriginAllowlist: [server.origin],
  } });
}

/** A filesystem export must never resolve peer-provided path fragments as blob keys. */
function checkExportManifest({ envelope }: { envelope: Envelope }, _optional = {}): void {
  const manifest = new Set(envelope.blobManifest);
  if ([...manifest].some(sha => !/^[a-f0-9]{64}$/.test(sha))) {
    throw new ValidationError({ message: "content export: the source returned an invalid blob hash; no export was saved." });
  }
  for (const entity of envelope.entities) {
    if (!entity || !Array.isArray(entity.requiredBlobs) || entity.requiredBlobs.some(sha => !manifest.has(sha))) {
      throw new ValidationError({ message: "content export: the source omitted required blob hashes from its manifest; no export was saved." });
    }
  }
}

/** Keep each transfer bounded while finishing an export larger than one peer-pull batch. */
async function downloadExportBlobs({ peer, envelope, outputDir }: { peer: Peer; envelope: Envelope; outputDir: string }, _optional = {}): Promise<void> {
  const blobSink = new LocalFsBlobStore({ rootDir: outputDir });
  let pending = envelope.blobManifest;
  while (pending.length > 0) {
    const result = await pullBlobsFromPeer({ deps: {
      ...peer, blobSink, workspaceId: EXPORT_WORKSPACE,
      computeStorageKey: ({ sha256 }) => computeBlobStorageKey({ workspaceId: EXPORT_WORKSPACE, sha256 }),
    }, required: { blobManifest: pending } });
    if (result.unavailable.length > 0) {
      throw new ValidationError({ message: `content export: ${result.unavailable.length} required blob(s) are unavailable on the source; no export was saved. Try again after restoring the missing media.` });
    }
    pending = result.deferredOverCap;
  }
}

/** Reserve the user's destination before credentials or network I/O; never delete existing files. */
async function reserveOutput({ outputDir }: { outputDir: string }, _optional = {}): Promise<void> {
  try { await mkdir(outputDir, { mode: 0o700 }); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new ValidationError({ message: "content export: the output directory already exists. Choose a new directory." });
    }
    throw error;
  }
}

/**
 * Tovu CLI composition over the existing Publish Content wire format and verified blob reader.
 * The source's own route authorizes and packs its content for any supported database dialect.
 * `bundle.json` is the completion marker; only verified, complete exports receive it.
 * @complexity O(entities + blobs), with one blob response in memory at a time.
 */
export async function runContentExportCommand(
  required: { server: string; workspaceId: string; out: string },
  optional: { readRequest?: () => Promise<string>; httpClient?: PeerHttpClient } = {},
): Promise<{ outputDir: string; entityCount: number; blobCount: number }> {
  const server = contentExportServer({ server: required.server });
  if (!required.workspaceId.trim()) throw new ValidationError({ message: "content export: --workspace is required." });
  if (!required.out.trim()) throw new ValidationError({ message: "content export: --out is required." });
  const outputDir = path.resolve(required.out);
  await reserveOutput({ outputDir });
  try {
    const apiKey = await contentExportCredential({ readRequest: optional.readRequest });
    const peer = { credential: { id: "content-export", label: "Content export", baseUrl: server.origin,
      remoteWorkspaceId: required.workspaceId, apiKey }, httpClient: optional.httpClient ?? exportHttpClient({ server }) };
    const envelope = await pullBundleFromPeer(peer);
    checkExportManifest({ envelope });
    await downloadExportBlobs({ peer, envelope, outputDir });
    // `skipped` is a transport projection, not part of GET /export's portable envelope.
    const { skipped: _skipped, ...bundle } = envelope;
    await writeFile(path.join(outputDir, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return { outputDir, entityCount: envelope.entities.length, blobCount: new Set(envelope.blobManifest).size };
  } catch (error) {
    await rm(outputDir, { recursive: true, force: true });
    throw error;
  }
}
