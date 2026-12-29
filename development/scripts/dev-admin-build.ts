/** Source-mode bridge to the same bounded, redacted builder used by local-site children. */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const output = process.argv[2];
if (!output) throw new Error('Usage: dev-admin-build.ts <output-directory>');
const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
delete env.VITE_TOVU_SITE_URL;
// Match apps/admin's prebuild lifecycle before loading its build adapter: a missing or changed
// @tovu/contracts dist must be prepared as well as the admin, including on a fresh install.
const requireFromHere = createRequire(import.meta.url);
const tsrsPackage = 'tsrs/package.json';
const { bin }: { bin: { tsrs: string } } = requireFromHere(tsrsPackage);
const tsrsLauncher = path.resolve(path.dirname(requireFromHere.resolve(tsrsPackage)), bin.tsrs);
execFileSync(process.execPath, [tsrsLauncher,
  '-p', path.resolve('packages/contracts/tsconfig.json')], { cwd: process.cwd(), env, stdio: 'inherit', timeout: 120_000 });
const { buildAdmin } = await import('../../apps/website/src/platform/site-dir/local-admin-bundle.js');
await buildAdmin({ repoRoot: process.cwd(), output: path.resolve(output), env });
