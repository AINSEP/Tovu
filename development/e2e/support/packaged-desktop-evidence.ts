import { createHash, type Hash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PackagedDesktopApp } from "../desktop/_app-target.js";

export interface PackagedBundleIdentity {
  format: "tovu-app-tree-sha256-v1";
  version: string;
  bundleName: string;
  executable: string;
  bundleSha256: string;
  files: number;
  bytes: number;
}

function hashBundleFile({ file, buffer }: { file: string; buffer: Buffer }, _optional = {}): string {
  const hash = createHash("sha256");
  const descriptor = openSync(file, "r");
  try {
    let count: number;
    while ((count = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally { closeSync(descriptor); }
}

interface BundleTree { root: string; relative: string; hash: Hash; buffer: Buffer; totals: { files: number; bytes: number } }

function hashBundleEntry({ root, relative, hash, buffer, totals }: BundleTree, _optional = {}): void {
  const file = path.join(root, relative);
  const stat = lstatSync(file);
  const name = relative.split(path.sep).join("/");
  const mode = stat.mode & 0o777;
  // Framework symlinks can cycle. Hash their target text, and visit each real directory once.
  if (stat.isSymbolicLink()) {
    hash.update(JSON.stringify([name, "symlink", readlinkSync(file)]));
  } else if (stat.isDirectory()) {
    hash.update(JSON.stringify([name, "directory", mode]));
    for (const child of readdirSync(file).sort()) hashBundleEntry({ root, relative: path.join(relative, child), hash, buffer, totals });
  } else if (stat.isFile()) {
    hash.update(JSON.stringify([name, "file", mode, stat.size, hashBundleFile({ file, buffer })]));
    totals.files++;
    totals.bytes += stat.size;
  } else {
    throw new Error(`Packaged registry cannot identify a non-file bundle entry: ${name}. Use an unpacked Tovu.app.`);
  }
}

/** Identify all shipped bytes, including Resources/tovu outside app.asar, with bounded memory.
 * Paths, timestamps and extended attributes are omitted so copying the bundle preserves identity. */
export function capturePackagedBundleIdentity({ app }: { app: PackagedDesktopApp }, _optional = {}): PackagedBundleIdentity {
  const hash = createHash("sha256");
  const totals = { files: 0, bytes: 0 };
  hashBundleEntry({ root: realpathSync(app.bundlePath), relative: "", hash, buffer: Buffer.allocUnsafe(1024 * 1024), totals });
  return { format: "tovu-app-tree-sha256-v1", version: app.version, bundleName: path.basename(app.bundlePath),
    executable: path.relative(app.bundlePath, app.executablePath).split(path.sep).join("/"),
    bundleSha256: hash.digest("hex"), ...totals };
}

function validBundleLabels({ version, bundleName, executable }: Record<string, unknown>, _optional = {}): boolean {
  return typeof version === "string" && version.trim().length > 0
    && typeof bundleName === "string" && /^[^/\\]+\.app$/i.test(bundleName)
    && typeof executable === "string" && /^Contents\/MacOS\/[^/\\]+$/.test(executable);
}

function validBundleCounts({ files, bytes }: Record<string, unknown>, _optional = {}): boolean {
  return typeof files === "number" && Number.isSafeInteger(files) && files > 0
    && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= 0;
}

export function parsePackagedBundleIdentity({ value }: { value: unknown }, _optional = {}): PackagedBundleIdentity | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fields = value as Record<string, unknown>;
  if (fields.format !== "tovu-app-tree-sha256-v1" || !validBundleLabels(fields)) return undefined;
  const { version, bundleName, executable, bundleSha256, files, bytes } = fields;
  if (typeof bundleSha256 !== "string" || !/^[a-f0-9]{64}$/.test(bundleSha256)) return undefined;
  if (!validBundleCounts(fields)) return undefined;
  // Project only the certificate fields; never copy arbitrary sidecar fields into evidence.
  return { format: "tovu-app-tree-sha256-v1", version: String(version), bundleName: String(bundleName),
    executable: String(executable), bundleSha256, files: Number(files), bytes: Number(bytes) };
}

export function packagedBundleEvidencePath({ output }: { output: string }, _optional = {}): string {
  return path.join(path.dirname(output), "packaged-bundle.json");
}

export function recordPackagedBundleEvidence({ app, env }: { app: PackagedDesktopApp; env: NodeJS.ProcessEnv }, _optional = {}): void {
  if (env.TOVU_E2E_REGISTRY_STAGE !== "packaged-desktop") return;
  const output = env.TOVU_E2E_REGISTRY_EVIDENCE;
  if (!output) throw new Error("Packaged registry requires an evidence path before recording the downloaded Tovu.app identity.");
  writeFileSync(packagedBundleEvidencePath({ output }), `${JSON.stringify(capturePackagedBundleIdentity({ app }), null, 2)}\n`, { mode: 0o600 });
}

export function readPackagedBundleEvidence({ output }: { output: string }, _optional = {}): PackagedBundleIdentity | undefined {
  try {
    return parsePackagedBundleIdentity({ value: JSON.parse(readFileSync(packagedBundleEvidencePath({ output }), "utf8")) });
  } catch { return undefined; }
}
