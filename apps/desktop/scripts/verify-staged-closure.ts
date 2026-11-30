/** Audit the actual app.asar and its sibling Resources/tovu.
 * Node's parent-aware resolver is enabled by the package script's explicit runtime flag. */
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { extractAll } from '@electron/asar';
import ts from 'typescript';
import { auditStagedClosure, createNodePackagingFilesystem, createNodeRuntimeResolver } from '@jini-ai/devops/packaging/electron';
import { createTypeScriptImportReader } from '@jini-ai/devops/packaging/electron/typescript';
import { payloadClosureScan, websiteSharedBundleProblems } from '../src/staged-closure-scan.ts';
import { websiteSharedParent } from '../src/website-shared-runtime.ts';
import { duplicatePackageInstances } from '../src/duplicate-package-instances.ts';
const fs = createNodePackagingFilesystem({});
const imports = createTypeScriptImportReader({ compiler: ts });
const resolver = createNodeRuntimeResolver({});
/** Both closures are mandatory; a missing stage is a failure, never an empty successful walk. */
function check({ payload, resources, app }: { payload: string; resources: string; app: string }): void {
  for (const entry of [path.join(payload, 'dist'), path.join(app, 'src', 'main', 'bootstrap.ts')]) {
    if (!existsSync(entry)) throw new Error(`staged closure input missing: ${entry}`);
  }
  const inputs = [
    // All of dist/ except agent-plugin skill folders, which agents read and the server never imports.
    { root: payload, scan: payloadClosureScan({ dist: path.join(payload, 'dist') }, { fs }), hostModules: new Set<string>() },
    { root: resources, packageRoots: [app], scan: [path.join(app, 'src', 'main', 'bootstrap.ts'), path.join(app, 'bin'), path.join(resources, 'website')], hostModules: new Set(['electron']) },
  ];
  // Match the bootstrap's parent rule, with import/require conditions retained by Node's resolver.
  const sharedResolver = { resolve(input: Parameters<typeof resolver.resolve>[0]) {
    return resolver.resolve({ ...input, fromFile: websiteSharedParent({ ...input, appPath: app, resourcesPath: resources }) });
  } };
  const results = inputs.map(input => auditStagedClosure({ ...input, fs, imports, resolver: sharedResolver }));
  const sharedProblems = websiteSharedBundleProblems({ website: path.join(resources, 'website') }, { fs });
  for (const duplicate of duplicatePackageInstances({ roots: [app], scope: '@jini-ai' })) {
    sharedProblems.push(`duplicate ${duplicate.name} in the shell archive: ${duplicate.paths.map(file => path.relative(resources, file)).join(', ')}`);
  }
  for (const problem of sharedProblems) console.error(`staged-closure: ${problem}`);
  for (const result of results) {
    for (const message of result.optIns) console.log(`staged-closure: allowed ${message}`);
    for (const problem of result.problems) console.error(`staged-closure: ${problem}`);
    console.log(`staged-closure: checked ${result.checked} files; ${result.problems.length} missing runtime imports`);
  }
  if (sharedProblems.length || results.some(result => result.problems.length)) process.exitCode = 1;
}
const archiveIndex = process.argv.indexOf('--asar');
const archive = archiveIndex < 0 ? undefined : process.argv[archiveIndex + 1];
if (!archive) throw new Error('--asar requires an archive path');
const resources = realpathSync(mkdtempSync(path.join(tmpdir(), 'tovu-closure-')));
try {
  const app = path.join(resources, 'app');
  extractAll(path.resolve(archive), app);
  // Preserve the archive's sibling website imports at the same relative resource location.
  cpSync(path.join(path.dirname(path.resolve(archive)), 'website'), path.join(resources, 'website'), { recursive: true });
  check({ payload: path.join(path.dirname(path.resolve(archive)), 'tovu'), resources, app });
} finally { rmSync(resources, { recursive: true, force: true }); }
