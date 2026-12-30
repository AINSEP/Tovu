import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { readFileSync } from 'node:fs';
import path from 'node:path';
// Desktop main loads this source directly; #src resolves to .ts here and .js in compiled builds.
import { resolveProductRoot } from '#src/platform/site-dir/product-root';
import { resolveApiConnectionRuntime, resolveRuntimeMode } from '#src/contracts/core/runtime-mode';
import type { RuntimeMode } from '@jini-ai/core/contracts/site/core-runtime-mode';

type Read = (file: string, encoding: 'utf8') => string;
function documentAt({ file, read }: { file: string; read: Read }, _optional = {}): Record<string, unknown> {
  return orFallbackSync({ work: () => {
    const value: unknown = JSON.parse(read(file, 'utf8'));
    return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
  }, fallback: {}, step: 'Read build metadata' });
}

/** Only build-owned version labels can become telemetry dimensions. */
function versionOf({ value }: { value: unknown }, _optional = {}): string | undefined {
  return typeof value === 'string' && value.length <= 64 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value) ? value : undefined;
}

function commitOf({ value }: { value: unknown }, _optional = {}): string | undefined {
  return typeof value === 'string' && /^[a-f0-9]{7,64}$/i.test(value) ? value.toLowerCase() : undefined;
}

function fullCommitOf({ value }: { value: unknown }, _optional = {}): string | undefined {
  const commit = commitOf({ value });
  return commit?.length === 40 || commit?.length === 64 ? commit : undefined;
}

/** Read the build-owned commit from the packaged manifest, independently of the display version. */
// A source launch can carry the same build SHA that packaging writes to the runtime manifest.
export function readBuildCommit({ productRoot }: { productRoot: string }, { read = readFileSync, env = process.env }: { read?: Read; env?: NodeJS.ProcessEnv } = {}): string | undefined {
  const manifest = documentAt({ file: path.join(productRoot, 'runtime-manifest.json'), read });
  // Display releases can use abbreviated IDs. Readiness identifies the full build.
  return fullCommitOf({ value: manifest.tovuSha }) ?? fullCommitOf({ value: env.TOVU_BUILD_SHA?.trim() });
}

let buildCommit: string | null | undefined;

/** Keep the build's identity stable across startup and history reads. */
export function processBuildCommit(_required: Record<string, never>, _optional: Record<string, never> = {}): string | undefined {
  buildCommit ??= readBuildCommit({ productRoot: resolveProductRoot({}) }) ?? null;
  return buildCommit ?? undefined;
}

/** Read the running product's manifest, beside its package.json in dist; source uses package version.
 * @param required Product root from the existing source/dist resolver, never the site directory.
 * @param optional Filesystem seam. @returns A bounded Tovu release; malformed metadata stays unknown.
 */
export function readBuildRelease({ productRoot }: { productRoot: string }, { read = readFileSync }: { read?: Read } = {}): string {
  const manifest = documentAt({ file: path.join(productRoot, 'runtime-manifest.json'), read });
  const version = versionOf({ value: manifest.tovuVersion });
  const sha = commitOf({ value: manifest.tovuSha });
  if (version && sha) return `tovu@${version}+${sha.slice(0, 7)}`;
  const pkg = documentAt({ file: path.join(productRoot, 'package.json'), read });
  return `tovu@${versionOf({ value: pkg.version }) ?? 'unknown'}-dev`;
}

/** The running product's plain version (`runtime-manifest.json`'s `tovuVersion`, else source `package.json`).
 * Why separate from {@link readBuildRelease}: incident records carry the bare version beside the Jini one;
 * the `tovu@…+sha` label is a telemetry release name. @returns undefined when neither holds a valid version.
 */
export function readProductVersion({ productRoot }: { productRoot: string }, { read = readFileSync }: { read?: Read } = {}): string | undefined {
  const manifest = documentAt({ file: path.join(productRoot, 'runtime-manifest.json'), read });
  return versionOf({ value: manifest.tovuVersion }) ?? versionOf({ value: documentAt({ file: path.join(productRoot, 'package.json'), read }).version });
}

let release: string | undefined;
/** Resolve once per process so live config changes cannot rewrite build identity. */
export function processBuildRelease(_required: Record<string, never>, _optional: Record<string, never> = {}): string {
  release ??= readBuildRelease({ productRoot: resolveProductRoot({}) });
  return release;
}

/** The existing site attribution's bounded host environment, also used before site boot for logs. */
export function telemetryEnvironment({ env, runtimeMode = resolveRuntimeMode({ env }) }: { env: NodeJS.ProcessEnv; runtimeMode?: RuntimeMode }, _optional = {}): 'local' | 'desktop' | 'production' {
  if (runtimeMode === 'production') return 'production';
  return resolveApiConnectionRuntime({ env }) === 'desktop' ? 'desktop' : 'local';
}
