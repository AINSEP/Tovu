import { createReadStream, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { BlobStorePort } from "@jini-ai/cms/media";
import type { DbOpsPort } from "@jini-ai/core/contracts/site/gated-mutations-ports";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import type { SiteBackupSources } from "../site-backup/sources.js";
import { siteMembers, temporary, verifyArchive, writeArchive } from "./archive.js";
import { automaticBackups, type Storage } from "./schedule.js";

type Deps = {
  siteBackupSources?: SiteBackupSources;
  siteStoragePaths: { readonly contentDbPath: string };
  dbOps: DbOpsPort;
  blobStore: BlobStorePort;
  siteAssistantSecretKeyring: Pick<KeyringPort, "derive">;
  workspaceId: string;
};
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function upload(deps: Deps, bytes: Uint8Array) {
  const sha256 = digest(bytes);
  const { storageKey } = await deps.blobStore.putIfAbsent({ workspaceId: deps.workspaceId, sha256, bytes });
  if (digest(await deps.blobStore.get({ storageKey })) !== sha256) throw new Error("Object verification failed.");
  return storageKey;
}

export function backupService(deps: Deps, reportError?: (error: unknown) => void) {
  const sources = deps.siteBackupSources;
  if (!sources) return undefined;
  const root = join(sources.siteDir, ".maintenance");
  const directory = join(root, "automatic");
  const path = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Bad automatic backup id.");
    return join(directory, id + ".backup");
  };
  const key = async (id: string) => ({ id, key: await deps.siteAssistantSecretKeyring.derive({
    workspaceId: deps.workspaceId, purpose: "automatic-site-backup", info: id,
  }) });
  async function requireRemote() {
    if (sources?.mediaUploadsDir !== null && !await sources?.isMediaRemote?.()) throw new Error("Connect object storage first.");
  }
  const storage: Storage = {
    bytes: id => statSync(path(id), { throwIfNoEntry: false })?.size ?? 0,
    async capture(id) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const staging = path(id) + ".part";
      try {
        const secret = await key(id);
        await temporary(async dir => {
          const files = await siteMembers(deps.dbOps, sources, dir, directory, deps.siteStoragePaths.contentDbPath);
          await writeArchive(staging, secret, files);
        });
        await rename(staging, path(id));
      } finally { await rm(staging, { force: true }); }
    },
    async verify(id) { await verifyArchive(path(id), await key(id)); },
    async replicate({ id }) {
      await requireRemote();
      const parts: string[] = [];
      for await (const chunk of createReadStream(path(id), { highWaterMark: 4 * 1024 * 1024 })) {
        parts.push(await upload(deps, chunk));
      }
      // The index is committed last. It contains only the opaque id and ordered encrypted object keys.
      const index = await upload(deps, Buffer.from(JSON.stringify({ id, parts })));
      return [...parts, index];
    },
    async remove({ id, remote }) {
      if (remote) {
        await requireRemote();
        for (const storageKey of remote) await deps.blobStore.remove({ storageKey });
      }
      await rm(path(id), { force: true });
    },
  };
  return automaticBackups(root, storage, Date.now, reportError);
}
