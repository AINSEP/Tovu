/** Audit the actual app.asar and its sibling Resources/tovu.
 * Node's parent-aware resolver is enabled by the package script's explicit runtime flag. */
import { constants, cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extractAll } from '@electron/asar';
import ts from 'typescript';
import { auditStagedClosure, createNodePackagingFilesystem, createNodeRuntimeResolver } from '@jini-ai/devops/packaging/electron';
import { createTypeScriptImportReader } from '@jini-ai/devops/packaging/electron/typescript';
import { payloadClosureScan } from '../src/staged-closure-scan.ts';
import { packagedSpeechHelperFailures } from '../src/speech/packaged-speech-asset.ts';
const fs = createNodePackagingFilesystem({});
const imports = createTypeScriptImportReader({ compiler: ts });
const resolver = createNodeRuntimeResolver({});
/** Both closures are mandatory; a missing stage is a failure, never an empty successful walk. */
function check({ payload, resources, app }: { payload: string; resources: string; app: string }): void {
  for (const entry of [path.join(payload, 'dist'), path.join(app, 'src', 'main', 'index.ts')]) {
    if (!existsSync(entry)) throw new Error(`staged closure input missing: ${entry}`);
  }
  const inputs = [
    // All of dist/ except agent-plugin skill folders, which agents read and the server never imports.
    { root: payload, scan: payloadClosureScan({ dist: path.join(payload, 'dist') }, { fs }), hostModules: new Set<string>() },
    { root: resources, packageRoots: [app], scan: [path.join(app, 'src', 'main', 'index.ts'), path.join(app, 'bin')], hostModules: new Set(['electron']) },
  ];
  const results = inputs.map(input => auditStagedClosure({ ...input, fs, imports, resolver }));
  for (const result of results) {
    for (const message of result.optIns) console.log(`staged-closure: allowed ${message}`);
    for (const problem of result.problems) console.error(`staged-closure: ${problem}`);
    console.log(`staged-closure: checked ${result.checked} files; ${result.problems.length} missing runtime imports`);
  }
  if (results.some(result => result.problems.length)) process.exitCode = 1;
}
/** The import walk cannot see non-JavaScript assets; macOS dictation compiles this one at runtime. */
function checkSpeechHelperAsset({ app }: { app: string }): void {
  const problems = packagedSpeechHelperFailures({ appRoot: app });
  for (const problem of problems) console.error(`staged-closure: ${problem}`);
  if (problems.length) process.exitCode = 1;
}
const archiveIndex = process.argv.indexOf('--asar');
const archive = archiveIndex < 0 ? undefined : process.argv[archiveIndex + 1];
if (!archive) throw new Error('--asar requires an archive path');
const resources = mkdtempSync(path.join(tmpdir(), 'tovu-closure-'));
try {
  // Shared website modules address this archive by its packaged name.
  const app = path.join(resources, 'app.asar');
  extractAll(path.resolve(archive), app);
  // Preserve the archive's sibling website imports at the same relative resource location.
  // Shared website modules can reach either the shell's dependencies or the site's. Audit both
  // inside the extracted layout so the closure guard still rejects imports outside the package.
  const packagedResources = path.dirname(path.resolve(archive));
  const copyOptions = { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true };
  cpSync(path.join(packagedResources, 'website'), path.join(resources, 'website'), copyOptions);
  const payload = path.join(resources, 'tovu');
  cpSync(path.join(packagedResources, 'tovu'), payload, copyOptions);
  check({ payload, resources, app });
  checkSpeechHelperAsset({ app });
} finally { rmSync(resources, { recursive: true, force: true }); }
