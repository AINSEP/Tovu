import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

/** Run the original entry point; redirect its data I/O so coverage retains the real source path. */
export function isolatedScript(
  { t, script }: { t: TestContext; script: string },
  _optional = {},
) {
  const repo = path.resolve(import.meta.dirname, "../../../..");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "tovu-script-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = ({ file, text }: { file: string; text: string }, _optional = {}) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, "utf8");
  };
  // Child-local builtin ports preserve the CLI's argv/import.meta.url guard and real classifier.
  write({ file: "data-ports.mjs", text: String.raw`
    import fs from 'node:fs'; import cp from 'node:child_process'; import path from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const repo = ${JSON.stringify(repo)}, root = ${JSON.stringify(root)}, script = ${JSON.stringify(script)};
    function dataPath({ file }, _optional = {}) {
      if (typeof file !== 'string' || !file.startsWith(repo + path.sep)) return file;
      const rel = path.relative(repo, file);
      if (/^(node_modules|development\/scripts)\//.test(rel)) return file;
      if (/(^|\/)(package|tsconfig[^/]*)\.json$/.test(rel)) return file;
      if (script === 'generate-seed-content.ts' && rel !== 'content/templates/starter/seed-content.json') return file;
      if (!/\.(json|tap|lcov|info)$/.test(rel) && !(script === 'check-coverage-integrity.ts' && /\.tsx?$/.test(rel))) return file;
      return path.join(root, rel);
    }
    for (const name of ['existsSync', 'readFileSync', 'writeFileSync']) {
      const original = fs[name];
      fs[name] = (file, ...args) => original(dataPath({ file }), ...args);
    }
    const exec = cp.execFileSync;
    cp.execFileSync = (command, args, options) => {
      if (command !== 'find') return exec(command, args, options);
      if (JSON.stringify(args) !== JSON.stringify(['apps/website/src/server', '-type', 'f', '-name', '*.test.ts'])) throw new Error('Unexpected server enumeration');
      return exec(command, args, { ...options, cwd: root });
    };
    syncBuiltinESMExports();
  ` });
  const run = ({ args = [] }: { args?: readonly string[] } = {}, _optional = {}) => spawnSync(
    process.execPath, ["--import", "tsx", "--import", path.join(root, "data-ports.mjs"), path.join(repo, "development/scripts", script), ...args],
    { cwd: repo, encoding: "utf8", timeout: 30_000, env: { ...process.env, TSX_TSCONFIG_PATH: "" } },
  );
  return { root, write, run };
}
