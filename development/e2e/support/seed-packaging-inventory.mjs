import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

/** Read only Tovu's stock inputs. Live databases and uploads of unseeded sites are not stock. */
export async function collectSeedInventory({ directory, packaged = false }, _optional = {}) {
  await requireDirectory({ directory });
  const files = [];
  let siteCount = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error("Seed tree contains a symbolic link; inspection refused");
    if (!entry.isDirectory()) {
      if (packaged) throw new Error("Unexpected file in packaged stock root; details withheld");
      continue;
    }
    const siteFiles = await readSeedSite({ directory: join(directory, entry.name), site: entry.name, packaged });
    if (siteFiles.length) siteCount++;
    files.push(...siteFiles);
  }
  if (!siteCount) throw new Error("No stock seed databases found; an empty seed comparison cannot prove packaging");
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { siteCount, files };
}

export async function inspectSeedImage({ stockDirectory, sitesDirectory }, _optional = {}) {
  await requireDirectory({ directory: sitesDirectory });
  const sitesEmpty = (await readdir(sitesDirectory)).length === 0;
  return { sitesEmpty, inventory: await collectSeedInventory({ directory: stockDirectory, packaged: true }) };
}

async function readSeedSite({ directory, site, packaged }, _optional = {}) {
  const seed = join(directory, "content.seed.db");
  const stat = await optionalStat({ file: seed });
  if (!stat) {
    if (packaged) throw new Error("Packaged stock site has no seed database; details withheld");
    return [];
  }
  if (packaged && (await readdir(directory)).some(name => !["content.seed.db", "uploads"].includes(name))) {
    throw new Error("Unexpected file in packaged stock site; details withheld");
  }
  const file = await hashSeedFile({ file: seed, path: `${site}/content.seed.db` });
  if (!file.size) throw new Error("Empty stock seed database; inspection refused");
  const uploads = join(directory, "uploads");
  const uploadStat = await optionalStat({ file: uploads });
  const blobs = uploadStat ? await readUploadTree({ directory: uploads, prefix: `${site}/uploads` }) : [];
  return [file, ...blobs];
}

async function readUploadTree({ directory, prefix }, _optional = {}) {
  await requireDirectory({ directory });
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name), path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await readUploadTree({ directory: file, prefix: path }));
    else files.push(await hashSeedFile({ file, path }));
  }
  return files;
}

async function hashSeedFile({ file, path }, _optional = {}) {
  const stat = await optionalStat({ file });
  if (stat?.isSymbolicLink()) throw new Error("Seed tree contains a symbolic link; inspection refused");
  if (!stat?.isFile()) throw new Error("Stock seed or upload is not a regular file; inspection refused");
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of createReadStream(file)) { size += chunk.length; hash.update(chunk); }
  } catch { throw new Error("Stock seed or upload bytes could not be read; file details withheld"); }
  return { path, size, sha256: hash.digest("hex") };
}

async function requireDirectory({ directory }, _optional = {}) {
  const stat = await optionalStat({ file: directory });
  if (stat?.isSymbolicLink()) throw new Error("Seed tree directory is a symbolic link; inspection refused");
  if (!stat?.isDirectory()) throw new Error("Seed inspection directory is absent or is not a directory; details withheld");
}

async function optionalStat({ file }, _optional = {}) {
  try { return await lstat(file); }
  catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error("Seed inspection could not read file metadata; details withheld");
  }
}
