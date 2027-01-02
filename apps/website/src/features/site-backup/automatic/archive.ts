import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, stat, type FileHandle } from "node:fs/promises";
import { siteTempRoot, SITE_TEMP_PREFIXES } from "#src/platform/temp/site-temp-roots";
import { assertFreeDiskSpace } from "@jini-ai/platform/fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import { SITE_BACKUP_DATABASE_PATH } from "@jini-ai/devops/backup/site/sources";
import type { DbOpsPort } from "@jini-ai/core/contracts/site/gated-mutations-ports";
import { collectSiteBackupFiles, readPlannedFile, type SiteBackupSources } from "../sources.js";

type Member = { path: string; bytes: number; content: AsyncIterable<Uint8Array> | Uint8Array[] };
export type ArchiveKey = { id: string; key: Uint8Array };

export async function temporary<T>(work: (dir: string) => Promise<T>) {
  const owned = siteTempRoot({ prefix: SITE_TEMP_PREFIXES.importDatabase });
  return owned({ work: ({ root }) => work(root) });
}

function memberSize(path: string, bytes: number) {
  return 4 + Buffer.byteLength(JSON.stringify([path, bytes])) + bytes;
}

async function fileSize(path: string) {
  try { return (await stat(path)).size; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function checkSpace(directory: string, destination: string, database: string, files: number) {
  // Include the WAL, nonce, tag and length-prefixed headers. The snapshot and encrypted
  // archive coexist, so reserve both when the temporary folder shares the site volume.
  const snapshot = await fileSize(database) + await fileSize(database + "-wal");
  const archive = 28 + memberSize(SITE_BACKUP_DATABASE_PATH, snapshot) + files;
  const sameVolume = (await stat(directory)).dev === (await stat(destination)).dev;
  if (!sameVolume) await assertFreeDiskSpace({ directory, requiredBytes: snapshot });
  await assertFreeDiskSpace({ directory: destination, requiredBytes: archive + (sameVolume ? snapshot : 0) });
}

/** Capture directly to private disk. A full recovery database must stay encrypted outside this scope. */
export async function siteMembers(dbOps: DbOpsPort, sources: SiteBackupSources, directory: string, destination: string, database: string) {
  const { restorePoint } = await dbOps.getCapabilities();
  if (restorePoint.kind !== "file-snapshot" || restorePoint.costClass !== "cheap") throw new Error("Automatic capture unavailable.");
  const { files } = await collectSiteBackupFiles({ sources, include: { database: false, plugins: true, themes: true, settings: true, media: true } });
  await checkSpace(directory, destination, database, files.reduce((sum, file) => sum + memberSize(file.path, file.bytes), 0));
  const { artifactRef } = await dbOps.captureRestorePoint({ scopeId: "automatic" }, { directory });
  return members(artifactRef, files);
}

async function* members(artifactRef: string, files: Awaited<ReturnType<typeof collectSiteBackupFiles>>["files"]): AsyncGenerator<Member> {
  yield { path: SITE_BACKUP_DATABASE_PATH, bytes: (await stat(artifactRef)).size, content: createReadStream(artifactRef) };
  for (const file of files) {
    const result = await readPlannedFile(file);
    if (!result.ok) throw new Error("Backup source changed.");
    yield { path: file.path, bytes: file.bytes, content: [result.bytes] };
  }
}

async function* encode(files: AsyncIterable<Member>) {
  for await (const file of files) {
    const header = Buffer.from(JSON.stringify([file.path, file.bytes]));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    yield length;
    yield header;
    let remaining = file.bytes;
    for await (const chunk of file.content) {
      remaining -= chunk.length;
      yield chunk;
    }
    if (remaining !== 0) throw new Error("Backup member size changed.");
  }
}

export async function writeArchive(path: string, { id, key }: ArchiveKey, files: AsyncIterable<Member>) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("site-backup-v1:" + id));
  const output = createWriteStream(path, { flags: "wx", mode: 0o600 });
  output.write(nonce);
  await pipeline(encode(files), cipher, output, { end: false });
  await new Promise<void>((resolve, reject) => {
    output.once("error", reject);
    output.end(cipher.getAuthTag(), resolve);
  });
}

async function readExactly(handle: FileHandle, size: number, offset: number) {
  const result = Buffer.alloc(size);
  let at = 0;
  while (at < size) {
    const { bytesRead } = await handle.read(result, at, size - at, offset + at);
    if (!bytesRead) throw new Error("Incomplete archive.");
    at += bytesRead;
  }
  return result;
}

async function decrypt(path: string, { id, key }: ArchiveKey, output: string) {
  const file = await open(path, "r");
  try {
    const size = (await file.stat()).size;
    const decipher = createDecipheriv("aes-256-gcm", key, await readExactly(file, 12, 0));
    decipher.setAAD(Buffer.from("site-backup-v1:" + id));
    decipher.setAuthTag(await readExactly(file, 16, size - 16));
    await pipeline(file.createReadStream({ start: 12, end: size - 17, autoClose: false }), decipher,
      createWriteStream(output, { flags: "wx", mode: 0o600 }));
  } finally { await file.close(); }
}

function member(header: Buffer) {
  const [name, bytes] = JSON.parse(header.toString()) as [string, number];
  if (typeof name !== "string" || /[\\:]/.test(name) || name.includes("\0") || name.split("/").some(part => ["", ".", ".."].includes(part))) throw new Error("Invalid backup path.");
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Invalid backup size.");
  return { name, bytes };
}

async function extract(path: string, dir: string) {
  const file = await open(path, "r");
  try {
    const total = (await file.stat()).size;
    let offset = 0;
    while (offset < total) {
      const length = (await readExactly(file, 4, offset)).readUInt32BE();
      if (length > 65536) throw new Error("Invalid header.");
      const { name, bytes } = member(await readExactly(file, length, offset + 4));
      offset += length + 4;
      if (offset + bytes > total) throw new Error("Incomplete member.");
      const dest = join(dir, name);
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      const output = createWriteStream(dest, { flags: "wx", mode: 0o600 });
      await pipeline(bytes ? createReadStream(path, { start: offset, end: offset + bytes - 1 }) : [Buffer.alloc(0)], output);
      offset += bytes;
    }
  } finally { await file.close(); }
}

/** Authenticate the entire stream before trusting a single member path. Never open the live database. */
export async function verifyArchive(path: string, key: ArchiveKey) {
  await temporary(async dir => {
    const plain = join(dir, "data");
    await decrypt(path, key, plain);
    const restored = join(dir, "restored");
    await extract(plain, restored);
    const db = openNativeSqlite(join(restored, SITE_BACKUP_DATABASE_PATH), { readonly: true });
    try {
      if (db.pragma("integrity_check", { simple: true }) !== "ok" || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()) {
        throw new Error("Database verification failed.");
      }
    } finally { db.close(); }
  });
}
