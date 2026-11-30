/** T27's fixed SMTP candidate witness; never installs packages or changes repository files. */
import { createHash } from "node:crypto";
import { satisfies, valid, validRange } from "semver";

export const TOVU_SMTP_RELEASE_CANDIDATE = "10.4.1";
const registryUrl = "https://registry.npmjs.org/nodemailer";
const artifactUrl = `https://registry.npmjs.org/nodemailer/-/nodemailer-${TOVU_SMTP_RELEASE_CANDIDATE}.tgz`;
const minimumAgeDays = 14;

interface SmtpReleaseEvidence {
  candidate: string;
  publishedAt: string;
  observedAt: string;
  minimumAgeDays: number;
  engines: string;
  nodeVersion: string;
  tarball: string;
  integrity: string;
  artifactBytes: number;
}

/** Registry JSON is an external input, even though the destination is fixed. */
function record({ value, label }: { value: unknown; label: string }, _optional = {}): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Nodemailer ${label} must be an object`);
  return value as Record<string, unknown>;
}

/** Credentials and redirects have no role in this public, fixed-candidate evidence request. */
async function request({ fetch, url, label }: {
  fetch: typeof globalThis.fetch; url: string; label: string;
}, _optional = {}): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) }); }
  catch (cause) { throw new Error(`Nodemailer ${label} request failed`, { cause }); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Nodemailer ${label} returned HTTP ${response.status}`);
  }
  return response;
}

/** Bound bytes before buffering; a broken registry response must not exhaust a cloud runner. */
async function readBytes({ response, limit, label }: {
  response: Response; limit: number; label: string;
}, _optional = {}): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`Nodemailer ${label} response has no body`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error(`Nodemailer ${label} exceeded its byte limit`);
      chunks.push(value);
    }
  } catch (cause) {
    await reader.cancel().catch(() => {});
    throw new Error(`Nodemailer ${label} could not be read within its byte limit`, { cause });
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

async function readMetadata({ fetch }: { fetch: typeof globalThis.fetch }, _optional = {}): Promise<unknown> {
  const response = await request({ fetch, url: registryUrl, label: "registry metadata" });
  const bytes = await readBytes({ response, limit: 16 * 1024 * 1024, label: "registry metadata" });
  try { return JSON.parse(bytes.toString("utf8")); }
  // A JSON parser's cause can quote the body; only fixed wording belongs in runner diagnostics.
  catch { throw new Error("Nodemailer registry metadata is not valid JSON"); }
}

/** Do not silently approve a dependency graph change while collecting this candidate's proof. */
function assertNoRuntimeDependencies({ manifest }: { manifest: Record<string, unknown> }, _optional = {}): void {
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    if (manifest[key] === undefined) continue;
    const dependencies = record({ value: manifest[key], label: "manifest dependencies" });
    if (Object.keys(dependencies).length) throw new Error("Nodemailer candidate dependencies require review");
  }
  for (const key of ["bundleDependencies", "bundledDependencies"]) {
    const bundled = manifest[key];
    if (bundled !== undefined && bundled !== false && !(Array.isArray(bundled) && bundled.length === 0))
      throw new Error("Nodemailer candidate bundled dependencies require review");
  }
}

function publication({ time, now }: { time: Record<string, unknown>; now: Date }, _optional = {}): string {
  const publishedAt = time[TOVU_SMTP_RELEASE_CANDIDATE];
  const timestamp = typeof publishedAt === "string" ? Date.parse(publishedAt) : NaN;
  if (!Number.isFinite(timestamp) || typeof publishedAt !== "string"
    || new Date(timestamp).toISOString() !== publishedAt)
    throw new Error("Nodemailer candidate publication timestamp is missing or invalid");
  // npm requires a release to be older than its cutoff; equality is conservatively refused too.
  if (now.getTime() - timestamp <= minimumAgeDays * 24 * 60 * 60 * 1000)
    throw new Error("Nodemailer candidate publication is not older than fourteen days");
  return publishedAt;
}

function artifactIntegrity({ manifest }: { manifest: Record<string, unknown> }, _optional = {}): string {
  const dist = record({ value: manifest.dist, label: "artifact metadata" });
  if (dist.tarball !== artifactUrl) throw new Error("Nodemailer artifact URL differs from the reviewed registry location");
  const integrity = dist.integrity;
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
    throw new Error("Nodemailer artifact requires a canonical SHA-512 integrity");
  const encoded = integrity.slice("sha512-".length);
  if (Buffer.from(encoded, "base64").toString("base64") !== encoded)
    throw new Error("Nodemailer artifact SHA-512 integrity is not canonical base64");
  return integrity;
}

function inspectManifest({ metadata, now, nodeVersion }: {
  metadata: unknown; now: Date; nodeVersion: string;
}, _optional = {}): Omit<SmtpReleaseEvidence, "artifactBytes"> {
  const root = record({ value: metadata, label: "registry metadata" });
  const versions = record({ value: root.versions, label: "registry manifest versions" });
  const manifest = record({ value: versions[TOVU_SMTP_RELEASE_CANDIDATE], label: "candidate manifest" });
  if (manifest.name !== "nodemailer" || manifest.version !== TOVU_SMTP_RELEASE_CANDIDATE)
    throw new Error("Nodemailer candidate manifest identity does not match the reviewed version");
  const time = record({ value: root.time, label: "publication times" });
  const publishedAt = publication({ time, now });
  const engines = record({ value: manifest.engines, label: "candidate engines" }).node;
  if (typeof engines !== "string" || !validRange(engines) || !valid(nodeVersion) || !satisfies(nodeVersion, engines))
    throw new Error("Nodemailer candidate engines do not support this runner's Node version");
  assertNoRuntimeDependencies({ manifest });
  return { candidate: TOVU_SMTP_RELEASE_CANDIDATE, publishedAt, observedAt: now.toISOString(),
    minimumAgeDays, engines, nodeVersion, tarball: artifactUrl, integrity: artifactIntegrity({ manifest }) };
}

/** Only this candidate is reviewed. Returned data is evidence, not authorization to update a pin. */
export async function inspectTovuSmtpRelease({ fetch, now, nodeVersion }: {
  fetch: typeof globalThis.fetch; now: Date; nodeVersion: string;
}, _optional = {}): Promise<SmtpReleaseEvidence> {
  if (!Number.isFinite(now.getTime())) throw new Error("Nodemailer evidence requires a valid observation time");
  const metadata = await readMetadata({ fetch });
  const evidence = inspectManifest({ metadata, now, nodeVersion });
  const response = await request({ fetch, url: evidence.tarball, label: "candidate artifact" });
  const bytes = await readBytes({ response, limit: 4 * 1024 * 1024, label: "candidate artifact" });
  const actual = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (actual !== evidence.integrity) throw new Error("Nodemailer artifact SHA-512 does not match the registry manifest");
  return { ...evidence, artifactBytes: bytes.length };
}
