/**
 * @file Tests for `verify-package-cli.ts` — the packaging backstop's asar lookup and exit-code
 * decision, driven through hand-written filesystem/verifier fakes — plus one end-to-end run of
 * `scripts/verify-package.ts` itself against a REAL asar archive, so the composition edge that binds
 * `node:fs` and the real verifier is proven to report a mismatch and exit 1.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPackageWithOptions, getRawHeader } from "@electron/asar";

import { runVerifyPackage, resolveAsarPath } from "./verify-package-cli.ts";
import type { VerifyPackageDirent, VerifyPackageFs, VerifyPackagePorts } from "./verify-package-cli.ts";
import type { AsarVerification } from "./asar-verify.ts";

const ROOT = "/desk";
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

/** A fake tree: directories (with their children) and files (with an mtime). Unknown paths throw on read. */
function fakeFs({ dirs = {}, files = {}, unreadable = [], sizes = {} }: {
  dirs?: Record<string, string[]>; files?: Record<string, number>; unreadable?: string[]; sizes?: Record<string, number>;
}): VerifyPackageFs {
  const isDir = (target: string) => target in dirs;
  return {
    existsSync: (target) => isDir(target) || target in files,
    readdirSync(target): VerifyPackageDirent[] {
      if (unreadable.includes(target) || !isDir(target)) throw Object.assign(new Error(`ENOENT ${target}`), { code: "ENOENT" });
      return dirs[target]!.map((name) => ({ name, isDirectory: () => isDir(path.join(target, name)) }));
    },
    statSync(target) {
      if (unreadable.includes(target) || !(isDir(target) || target in files)) throw new Error(`Cannot stat ${target}`);
      return { mtimeMs: files[target] ?? 0, size: sizes[target] ?? 1, isFile: () => target in files };
    },
  };
}

function harness(fs: VerifyPackageFs, overrides: Partial<VerifyPackagePorts> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const verified: string[] = [];
  const npmChecked: string[][] = [];
  const ptyChecked: string[][] = [];
  const noticesChecked: { resourcesDirs: string[]; stagedLicensesDir: string }[] = [];
  const tovuNoticesChecked: { resourcesDirs: string[]; stagedLicensesDir: string; repoRoot: string }[] = [];
  const ports: VerifyPackagePorts = {
    fs,
    verify({ asarPath, sourceRoot, prefixes }, _options = {}): AsarVerification {
      verified.push(`${asarPath}|${sourceRoot}|${prefixes.join(",")}`);
      return { checkedCount: 3, mismatches: [] };
    },
    isEmptyVerification: ({ checkedCount }, _options = {}) => checkedCount === 0,
    formatMismatchReport: ({ mismatches }, _options = {}) => `REPORT(${mismatches.map((item) => item.relPath).join(",")})`,
    bundledNpmFailures({ resourcesDirs }, _options = {}) { npmChecked.push(resourcesDirs); return []; },
    ptyHelperFailures({ resourcesDirs }, _options = {}) { ptyChecked.push(resourcesDirs); return []; },
    electronNoticeFailures(input, _optional = {}) { noticesChecked.push(input); return []; },
    tovuNoticeFailures(input, _optional = {}) { tovuNoticesChecked.push(input); return []; },
    prefixes: ["src", "dist"],
    stdout: { write: (text: string) => out.push(text) },
    stderr: { write: (text: string) => err.push(text) },
    ...overrides,
  };
  return { ports, out, err, verified, npmChecked, ptyChecked, noticesChecked, tovuNoticesChecked };
}

const macApp = `${ROOT}/release/mac-arm64/Tovu.app`;
const macAsar = `${macApp}/Contents/Resources/app.asar`;
const winResources = `${ROOT}/release/win-unpacked/resources`;
const winAsar = `${winResources}/app.asar`;

function noticeFiles({ resourcesDirs }: { resourcesDirs: string[] }, _optional = {}): Record<string, number> {
  return Object.fromEntries(resourcesDirs.flatMap((dir) => [
    [path.join(dir, "licenses/LICENSE.electron.txt"), 1],
    [path.join(dir, "licenses/LICENSES.chromium.html"), 1],
  ]));
}

/** release/ holding a mac bundle (nested one level), a win-unpacked tree, a stray file, and an unreadable dir. */
function releaseTree({ macMtime, winMtime }: { macMtime: number; winMtime: number }): VerifyPackageFs {
  return fakeFs({
    dirs: {
      [`${ROOT}/release`]: ["mac-arm64", "win-unpacked", "locked", "builder-debug.yml"],
      [`${ROOT}/release/mac-arm64`]: ["Tovu.app"],
      [macApp]: ["Contents"],
      [`${ROOT}/release/win-unpacked`]: ["resources"],
      [winResources]: ["app.asar"],
      [`${ROOT}/release/locked`]: [],
    },
    files: {
      [macAsar]: macMtime, [winAsar]: winMtime, [`${ROOT}/release/builder-debug.yml`]: 1,
      ...noticeFiles({ resourcesDirs: [path.dirname(macAsar), winResources, "/probe/Resources"] }),
    },
    unreadable: [`${ROOT}/release/locked`],
  });
}

test("an explicit --asar wins over release/ and a clean comparison with npm present exits 0", () => {
  const { ports, out, err, verified, npmChecked } = harness(releaseTree({ macMtime: 5, winMtime: 9 }));
  assert.equal(runVerifyPackage({ argv: ["--asar", "/probe/Resources/app.asar"], desktopRoot: ROOT }, ports), 0);
  assert.deepEqual(verified, [`/probe/Resources/app.asar|${ROOT}|src,dist`]);
  // The explicit asar's own resources dir plus EVERY packaged layout under release/ is npm-checked.
  assert.deepEqual(npmChecked, [["/probe/Resources", `${macApp}/Contents/Resources`, winResources]]);
  assert.deepEqual(out, [
    "verify-package: checking /probe/Resources/app.asar against source under src, dist\n",
    "verify-package: 3 file(s) checked\n",
    "verify-package: OK — bundled npm present in 3 resources dir(s)\n",
    "verify-package: OK — Electron and Chromium notices present in 3 resources dir(s)\n",
    "verify-package: OK — every file byte-identical to source\n",
  ]);
  assert.deepEqual(err, []);
});

test("without --asar the newest app.asar across the mac and win-unpacked layouts is verified", () => {
  for (const [macMtime, winMtime, expected] of [[9, 5, macAsar], [5, 9, winAsar]] as const) {
    const { ports, verified, npmChecked } = harness(releaseTree({ macMtime, winMtime }));
    assert.equal(runVerifyPackage({ argv: [], desktopRoot: ROOT }, ports), 0);
    assert.equal(verified[0]!.split("|")[0], expected);
    // The chosen asar's resources dir is not listed twice.
    assert.equal(npmChecked[0]!.length, 2);
  }
});

test("a bare --asar with no path falls back to searching release/", () => {
  const { ports, verified } = harness(releaseTree({ macMtime: 9, winMtime: 5 }));
  assert.equal(runVerifyPackage({ argv: ["--asar"], desktopRoot: ROOT }, ports), 0);
  assert.equal(verified[0]!.split("|")[0], macAsar);
});

test("no app.asar anywhere (or no release/ at all) is a failure, not a pass", () => {
  for (const fs of [fakeFs({}), fakeFs({ dirs: { [`${ROOT}/release`]: [] } })]) {
    const { ports, out, err, verified } = harness(fs);
    assert.equal(runVerifyPackage({ argv: [], desktopRoot: ROOT }, ports), 1);
    assert.deepEqual(verified, []);
    assert.deepEqual(out, []);
    assert.deepEqual(err, [`verify-package: no app.asar found under ${ROOT}/release (checked *.app bundles and win-unpacked) — did electron-builder run?\n`]);
  }
});

test("verifying zero files exits 1 and never reaches the npm check", () => {
  const { ports, err, npmChecked } = harness(fakeFs({}), { verify: () => ({ checkedCount: 0, mismatches: [] }) });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/a/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.match(err.join(""), /^verify-package: verified nothing — path-separator or prefix bug .*this is a failure, not a clean pass\n$/);
  assert.deepEqual(npmChecked, []);
});

test("a byte mismatch exits 1 with the formatted report and never reaches the npm check", () => {
  const mismatches = [{ relPath: "src/a.ts", reason: "content differs" }, { relPath: "dist/b.js", reason: "missing" }];
  const { ports, err, npmChecked } = harness(fakeFs({}), { verify: () => ({ checkedCount: 2, mismatches }) });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/a/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.deepEqual(err, ["verify-package: REPORT(src/a.ts,dist/b.js)\n"]);
  assert.deepEqual(npmChecked, []);
});

test("a missing bundled npm exits 1 and lists every missing file", () => {
  const { ports, out, err } = harness(fakeFs({}), {
    bundledNpmFailures: ({ resourcesDirs }, _options = {}) => resourcesDirs.map((dir) => `npm/bin/npx-cli.js (under ${dir})`),
  });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/a/Resources/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.equal(err.length, 1);
  assert.ok(err[0]!.startsWith("verify-package: bundled npm is missing from the packaged app:\n  npm/bin/npx-cli.js (under /a/Resources)\n"));
  assert.match(err[0]!, /electron-builder\.yml's two npm extraResources entries/);
  assert.ok(!out.some((line) => line.includes("OK")));
});

// node-pty 1.1.0 ships prebuilds/darwin-arm64/spawn-helper as 0644; staging sets the bits, and this
// backstop proves the packaged copy kept them (open-bugs 11-02 o1: the release branch lacked staging's fix).
test("a non-executable or missing node-pty spawn-helper exits 1 and names every file", () => {
  const { ports, out, err, ptyChecked } = harness(fakeFs({}), {
    ptyHelperFailures: ({ resourcesDirs }, _options = {}) => resourcesDirs.map((dir) => `${dir}/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper (mode 644)`),
  });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/a/Resources/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.deepEqual(ptyChecked, []);
  assert.equal(err.length, 1);
  assert.ok(err[0]!.startsWith("verify-package: node-pty spawn-helper is missing or not executable in the packaged app:\n  /a/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper (mode 644)\n"));
  assert.match(err[0]!, /posix_spawnp failed/);
  assert.ok(!out.some((line) => line.includes("every file byte-identical")));
});

test("the spawn-helper check reads the same resources dirs as the npm check", () => {
  const { ports, npmChecked, ptyChecked } = harness(releaseTree({ macMtime: 5, winMtime: 9 }));
  assert.equal(runVerifyPackage({ argv: [], desktopRoot: ROOT }, ports), 0);
  assert.deepEqual(ptyChecked, npmChecked);
});

for (const resources of ["/extracted/Tovu.app/Contents/Resources", "/extracted/windows/resources"]) {
  for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"]) {
    for (const defect of ["missing", "empty", "directory", "unreadable"] as const) {
      test(`packaged notices: ${resources}, ${name} ${defect} refuses release`, () => {
        const target = path.join(resources, "licenses", name);
        const files = noticeFiles({ resourcesDirs: [resources] });
        if (defect === "missing" || defect === "directory") delete files[target];
        const fs = fakeFs({
          files, dirs: defect === "directory" ? { [target]: [] } : {},
          sizes: defect === "empty" ? { [target]: 0 } : {},
          unreadable: defect === "unreadable" ? [target] : [],
        });
        const { ports, out, err } = harness(fs);
        assert.equal(runVerifyPackage({ argv: ["--asar", path.join(resources, "app.asar")], desktopRoot: ROOT }, ports), 1);
        assert.match(err.join(""), /Electron or Chromium license notices are missing, empty, or not regular files/);
        assert.ok(err.join("").includes(target), "the refusal must identify the broken notice in the extracted app");
        assert.match(err.join(""), /npm run stage.*electron-builder\.yml/s);
        assert.ok(!out.some((line) => line.includes("OK")), "a refused package must not print a success");
      });
    }
  }
}

test("valid notices in release cannot conceal missing notices beside an explicit extracted archive", () => {
  const { ports, err } = harness(releaseTree({ macMtime: 9, winMtime: 5 }));
  assert.equal(runVerifyPackage({ argv: ["--asar", "/extracted/resources/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.ok(err.join("").includes(path.join("/extracted/resources", "licenses/LICENSE.electron.txt")));
  assert.ok(err.join("").includes(path.join("/extracted/resources", "licenses/LICENSES.chromium.html")));
});

test("a stale release bundle missing notices refuses verification even when the selected bundle has them", () => {
  const tree = releaseTree({ macMtime: 9, winMtime: 5 });
  const { ports, err } = harness({
    ...tree,
    statSync(target) {
      if (target === path.join(winResources, "licenses/LICENSES.chromium.html")) throw new Error("ENOENT");
      return tree.statSync(target);
    },
  });
  assert.equal(runVerifyPackage({ argv: [], desktopRoot: ROOT }, ports), 1);
  assert.ok(err.join("").includes(path.join(winResources, "licenses/LICENSES.chromium.html")));
});

test("missing or stale Electron notices refuse packaging without printing a success message", () => {
  const { ports, out, err } = harness(fakeFs({}), {
    electronNoticeFailures: () => ["/a/Resources/licenses/LICENSES.chromium.html (differs from staged Electron notice)"],
  });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/a/Resources/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.match(err.join(""), /Electron license notices are missing or differ from staging/);
  assert.match(err.join(""), /\/a\/Resources\/licenses\/LICENSES.chromium.html/);
  assert.match(err.join(""), /npm run stage/);
  assert.ok(!out.some(line => line.includes("OK")));
});

test("Electron notices are checked in every bundle including an explicit archive outside release", () => {
  const { ports, noticesChecked, npmChecked } = harness(releaseTree({ macMtime: 5, winMtime: 9 }));
  assert.equal(runVerifyPackage({ argv: ["--asar", "/probe/Resources/app.asar"], desktopRoot: ROOT }, ports), 0);
  assert.deepEqual(noticesChecked, [{ resourcesDirs: npmChecked[0], stagedLicensesDir: `${ROOT}/staging/licenses` }]);
});

test("missing or stale Tovu notices refuse packaging without printing success", () => {
  const { ports, out, err } = harness(fakeFs({
    files: noticeFiles({ resourcesDirs: ["/probe/Resources"] }),
  }), {
    tovuNoticeFailures: () => ["/probe/Resources/licenses/NOTICE.tovu.txt (differs from current Tovu source notice)"],
  });
  assert.equal(runVerifyPackage({ argv: ["--asar", "/probe/Resources/app.asar"], desktopRoot: ROOT }, ports), 1);
  assert.match(err.join(""), /Tovu distribution notices are missing or differ from source/);
  assert.match(err.join(""), /\/probe\/Resources\/licenses\/NOTICE.tovu.txt/);
  assert.match(err.join(""), /npm run stage/);
  assert.ok(!out.some(line => line.includes("OK")));
});

test("Tovu notices use the current checkout and every bundle including an explicit archive", () => {
  const { ports, tovuNoticesChecked, npmChecked } = harness(releaseTree({ macMtime: 5, winMtime: 9 }));
  assert.equal(runVerifyPackage({ argv: ["--asar", "/probe/Resources/app.asar"], desktopRoot: ROOT }, ports), 0);
  assert.deepEqual(tovuNoticesChecked, [{
    resourcesDirs: npmChecked[0], stagedLicensesDir: `${ROOT}/staging/licenses`, repoRoot: path.resolve(ROOT, "../.."),
  }]);
});

/** `createPackageWithOptions` resolves before the write stream flushes; wait for the complete size
 *  (same workaround and reason as `asar-verify.test.ts`'s `packArchive`). */
async function packArchive(root: string, asarPath: string): Promise<void> {
  await createPackageWithOptions(root, asarPath, {});
  const { header, headerSize } = getRawHeader(asarPath);
  const size = (node: { files?: Record<string, unknown>; size?: number }): number =>
    node.files ? Object.values(node.files).reduce<number>((sum, child) => sum + size(child as typeof node), 0) : node.size ?? 0;
  const complete = 8 + headerSize + size(header as never);
  const deadline = Date.now() + 10_000;
  while (statSync(asarPath).size < complete) {
    assert.ok(Date.now() < deadline, "app.asar never reached its complete size");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("scripts/verify-package.ts exits 1 and names the file when a real asar carries a file source does not have", async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "verify-package-cli-"));
  try {
    const probe = "zz-verify-package-cli-probe-not-in-source.txt";
    mkdirSync(path.join(scratch, "tree", "src"), { recursive: true });
    writeFileSync(path.join(scratch, "tree", "src", probe), "probe");
    const asarPath = path.join(scratch, "Resources", "app.asar");
    mkdirSync(path.dirname(asarPath), { recursive: true });
    await packArchive(path.join(scratch, "tree"), asarPath);
    const run = spawnSync(process.execPath, [path.join(DESKTOP_ROOT, "scripts/verify-package.ts"), "--asar", asarPath], {
      cwd: DESKTOP_ROOT, encoding: "utf8", timeout: 60_000,
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, new RegExp(`verify-package: checking ${asarPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} against source under src, bin, src/main/index\\.ts, dist\\n`));
    assert.match(run.stdout, /verify-package: 1 file\(s\) checked/);
    assert.match(run.stderr, new RegExp(`src/${probe.replace(/\./g, "\\.")}`));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("archive closure and byte verification select the same newest archive", () => {
  const fs = releaseTree({ macMtime: 5, winMtime: 9 });
  assert.equal(resolveAsarPath({ fs, argv: [], desktopRoot: ROOT }), winAsar);
  assert.equal(resolveAsarPath({ fs, argv: ['--asar', '/chosen/app.asar'], desktopRoot: ROOT }), '/chosen/app.asar');
});

/** A real desktop-shaped archive and real verification scripts; only their data/install tree is a fixture. */
function closureArchiveFixture(scratch: string) {
  // The install mirrors the real one: apps/desktop is a root npm workspace, so the copied scripts
  // find nested packages in desktop/node_modules and hoisted ones in the parent's node_modules.
  // The archive tree and Resources sit OUTSIDE that parent, so they never see the repo's packages.
  const desktop = path.join(scratch, 'install', 'desktop');
  const tree = path.join(scratch, 'tree');
  const resources = path.join(scratch, 'Resources');
  function write(file: string, value: unknown): void {
    const target = path.join(scratch, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  }
  for (const file of ['scripts/verify-package.ts', 'scripts/verify-staged-closure.ts', 'src/asar-verify.ts', 'src/staged-closure-scan.ts', 'src/website-shared-runtime.ts', 'src/duplicate-package-instances.ts', 'src/verify-package-cli.ts', 'src/closure-check-result.ts', 'src/packaged-electron-notices.ts', 'src/tovu-distribution-notices.ts']) {
    mkdirSync(path.dirname(path.join(desktop, file)), { recursive: true });
    copyFileSync(path.join(DESKTOP_ROOT, file), path.join(desktop, file));
  }
  symlinkSync(path.join(DESKTOP_ROOT, 'node_modules'), path.join(desktop, 'node_modules'), 'junction');
  symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(scratch, 'install', 'node_modules'), 'junction');
  write('install/desktop/package.json', { type: 'module' });
  // The Electron entry, `package.json`'s `main`: both verifiers name it (`VERIFIED_PREFIXES` as a checked
  // prefix, `verify-staged-closure.ts` as the closure's scan root), so the archive and its source must both ship it.
  write('install/desktop/src/main/index.ts', "import '@jini-ai/daemon';");
  write('tree/src/main/index.ts', "import '@jini-ai/daemon';");
  write('install/desktop/src/main/bootstrap.ts', "await import('./index.ts');");
  write('tree/src/main/bootstrap.ts', "await import('./index.ts');");
  for (const file of ['src/check.ts', 'bin/check.js', 'dist/check.js']) {
    write(`install/desktop/${file}`, 'export const ok = true;');
    write(`tree/${file}`, 'export const ok = true;');
  }
  write('tree/package.json', { name: 'shell', type: 'module' });
  write('tree/node_modules/@jini-ai/daemon/package.json', { name: '@jini-ai/daemon', type: 'module', exports: './dist/index.js' });
  write('tree/node_modules/@jini-ai/daemon/dist/index.js', "import { createRequire } from 'node:module'; export const parse = () => createRequire(import.meta.url)('smol-toml');");
  write('Resources/tovu/package.json', { name: 'payload', type: 'module' });
  write('Resources/tovu/dist/server.js', 'export const ok = true;');
  write('Resources/npm/bin/npx-cli.js', '// npm sentinel');
  write('Resources/npm/node_modules/@npmcli/arborist/package.json', {});
  for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
    write(`install/desktop/staging/licenses/${name}`, `Electron notice: ${name}`);
    write(`Resources/licenses/${name}`, `Electron notice: ${name}`);
  }
  // The verifier resolves the checkout two levels above the fixture desktop, just as in apps/desktop.
  for (const [source, name] of [['LICENSE', 'LICENSE.tovu.txt'], ['NOTICE', 'NOTICE.tovu.txt'], ['apps/site-chat/public/remixicon-LICENSE.md', 'LICENSE.remixicon.txt']]) {
    write(source!, `Tovu notice: ${name}`);
    write(`install/desktop/staging/licenses/${name}`, `Tovu notice: ${name}`);
    write(`Resources/licenses/${name}`, `Tovu notice: ${name}`);
  }
  mkdirSync(path.join(resources, 'website'), { recursive: true });
  // Builds are forbidden in this dispatch. Exercise the actual Jini source, while the separate
  // installed-peer test continues to fail visibly until those new exports are built/published.
  // A linked Jini checkout has that source; the npm-published package ships only dist/ (release
  // run 41393413091 failed on the missing src/ entry.ts), so then the published exports load as-is.
  const devops = [DESKTOP_ROOT, REPO_ROOT].map((dir) => path.join(dir, 'node_modules/@jini-ai/devops')).find((dir) => existsSync(dir));
  const jiniSource = path.join(realpathSync(devops ?? path.join(REPO_ROOT, 'node_modules/@jini-ai/devops')), 'src/packaging/electron/');
  const jini = pathToFileURL(jiniSource);
  const fromSource = existsSync(path.join(jiniSource, 'entry.ts'));
  const hook = path.join(scratch, 'source-hooks.mjs');
  writeFileSync(hook, `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (${fromSource} && specifier === '@jini-ai/devops/packaging/electron') return next(${JSON.stringify(new URL('entry.ts', jini).href)}, context);
      if (${fromSource} && specifier === '@jini-ai/devops/packaging/electron/typescript') return next(${JSON.stringify(new URL('typescript.ts', jini).href)}, context);
      try { return next(specifier, context); }
      catch (error) {
        if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || !specifier.endsWith('.js')) throw error;
        return next(specifier.slice(0, -3) + '.ts', context);
      }
    } });`);
  const run = (archive: string) => spawnSync(process.execPath, [path.join(desktop, 'scripts/verify-package.ts'), '--asar', archive], {
    cwd: desktop, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${pathToFileURL(hook).href}` },
  });
  return { tree, resources, write, run };
}

test('verify-package checks extracted notices before the archive closure audit', async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-notices-'));
  try {
    const fixture = closureArchiveFixture(scratch);
    const archive = path.join(fixture.resources, 'app.asar');
    await packArchive(fixture.tree, archive);
    fixture.write('Resources/licenses/LICENSE.electron.txt', '');
    rmSync(path.join(fixture.resources, 'licenses/LICENSES.chromium.html'));
    const refused = fixture.run(archive);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /Electron or Chromium license notices/);
    assert.ok(refused.stderr.includes(path.join(fixture.resources, 'licenses/LICENSE.electron.txt')));
    assert.ok(refused.stderr.includes(path.join(fixture.resources, 'licenses/LICENSES.chromium.html')));
    assert.doesNotMatch(refused.stdout, /OK|staged-closure:/);
    assert.doesNotMatch(refused.stderr, /staged-closure:/);
    fixture.write('Resources/licenses/LICENSE.electron.txt', 'Electron notice: LICENSE.electron.txt');
    fixture.write('Resources/licenses/LICENSES.chromium.html', 'Electron notice: LICENSES.chromium.html');
    const restored = fixture.run(archive);
    assert.equal(restored.status, 1, restored.stderr);
    assert.match(restored.stdout, /OK — Electron and Chromium notices present/);
    assert.match(restored.stderr, /staged-closure: .*smol-toml/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('verify-package script refuses a real package with a missing Electron notice', async t => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-notices-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const fixture = closureArchiveFixture(scratch);
  const archive = path.join(fixture.resources, 'app.asar');
  await packArchive(fixture.tree, archive);
  const missing = path.join(fixture.resources, 'licenses/LICENSES.chromium.html');
  rmSync(missing);
  const result = fixture.run(archive);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Electron license notices are missing or differ from staging/);
  assert.ok(result.stderr.includes(missing), result.stderr);
  assert.ok(!result.stdout.includes('OK — every file byte-identical to source'), result.stdout);
});

test('verify-package script refuses a real package with a missing Tovu notice', async t => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-tovu-notices-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const fixture = closureArchiveFixture(scratch);
  const archive = path.join(fixture.resources, 'app.asar');
  await packArchive(fixture.tree, archive);
  const missing = path.join(fixture.resources, 'licenses/LICENSE.remixicon.txt');
  rmSync(missing);
  const result = fixture.run(archive);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Tovu distribution notices are missing or differ from source/);
  assert.ok(result.stderr.includes(missing), result.stderr);
  assert.ok(!result.stdout.includes('OK'), result.stdout);
});

test('verify-package audits the real archive: missing smol-toml fails, a complete archive passes', async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-closure-'));
  try {
    const fixture = closureArchiveFixture(scratch);
    const missingArchive = path.join(fixture.resources, 'missing.asar');
    await packArchive(fixture.tree, missingArchive);
    const missing = fixture.run(missingArchive);
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stdout, /OK — every file byte-identical to source/, missing.stderr);
    assert.match(missing.stderr, /staged-closure: .*smol-toml/);
    fixture.write('tree/node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.cjs' });
    fixture.write('tree/node_modules/smol-toml/index.cjs', 'exports.parse = () => ({});');
    const completeArchive = path.join(fixture.resources, 'complete.asar');
    await packArchive(fixture.tree, completeArchive);
    const complete = fixture.run(completeArchive);
    assert.equal(complete.status, 0, complete.stderr);
    assert.match(complete.stdout, /staged-closure: checked .*0 missing runtime imports/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('verify-package refuses Jini sources inlined into the shipped website resources', async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-inlined-jini-'));
  try {
    const fixture = closureArchiveFixture(scratch);
    fixture.write('tree/node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.cjs' });
    fixture.write('tree/node_modules/smol-toml/index.cjs', 'exports.parse = () => ({});');
    fixture.write('Resources/website/src/error-reporter.ts', '// ../../node_modules/@jini-ai/core/dist/errors/reporter.js\nexport const duplicate = true;');
    const archive = path.join(fixture.resources, 'inlined.asar');
    await packArchive(fixture.tree, archive);
    const result = fixture.run(archive);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /website.*error-reporter\.ts.*inlined.*@jini-ai/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('verify-package rejects a second physical Jini package in the shell archive', async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-duplicate-jini-'));
  try {
    const fixture = closureArchiveFixture(scratch);
    fixture.write('tree/node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.cjs' });
    fixture.write('tree/node_modules/smol-toml/index.cjs', 'exports.parse = () => ({});');
    fixture.write('tree/node_modules/@jini-ai/daemon/node_modules/@jini-ai/daemon/package.json', {
      name: '@jini-ai/daemon', type: 'module', exports: './dist/index.js',
    });
    fixture.write('tree/node_modules/@jini-ai/daemon/node_modules/@jini-ai/daemon/dist/index.js', 'export const duplicate = true;');
    const archive = path.join(fixture.resources, 'duplicate.asar');
    await packArchive(fixture.tree, archive);
    const result = fixture.run(archive);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /duplicate.*@jini-ai\/daemon/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('archive closure resolves website import and require edges from the shell and rejects a missing edge', async () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'verify-package-website-closure-'));
  try {
    const fixture = closureArchiveFixture(scratch);
    fixture.write('tree/node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.cjs' });
    fixture.write('tree/node_modules/smol-toml/index.cjs', 'exports.parse = () => ({});');
    fixture.write('Resources/website/package.json', { type: 'module' });
    fixture.write('Resources/website/src/probe.ts', `import { createRequire } from 'node:module';
      import '@jini-ai/probe'; export const load = () => createRequire(import.meta.url)('@jini-ai/probe');`);
    fixture.write('tree/node_modules/@jini-ai/probe/package.json', {
      name: '@jini-ai/probe', type: 'module', exports: { import: './dist/import.js', require: './dist/require.cjs' },
    });
    fixture.write('tree/node_modules/@jini-ai/probe/dist/import.js', 'export const ok = true;');
    const missing = path.join(fixture.resources, 'missing-edge.asar');
    await packArchive(fixture.tree, missing);
    const failed = fixture.run(missing);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /website.*probe\.ts.*@jini-ai\/probe/);
    fixture.write('tree/node_modules/@jini-ai/probe/dist/require.cjs', 'exports.ok = true;');
    const complete = path.join(fixture.resources, 'complete-edges.asar');
    await packArchive(fixture.tree, complete);
    const passed = fixture.run(complete);
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /0 missing runtime imports/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
