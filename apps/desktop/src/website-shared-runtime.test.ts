import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const RUNTIME = new URL("./website-shared-runtime.ts", import.meta.url).href;

test("packaged website resolution preserves import and require conditions and never borrows a missing package", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "website resolution "));
  try {
    const resources = path.join(scratch, "Resources");
    const appPath = path.join(resources, "app.asar");
    const write = ({ file, source }: { file: string; source: string }) => {
      const target = path.join(scratch, file);
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, source);
    };
    write({ file: "Resources/app.asar/package.json", source: '{"type":"module"}' });
    write({ file: "Resources/website/package.json", source: '{"type":"module"}' });
    write({ file: "Resources/app.asar/node_modules/@jini-ai/probe/package.json", source: JSON.stringify({
      name: "@jini-ai/probe", type: "module", exports: { import: "./import.js", require: "./require.cjs" },
    }) });
    write({ file: "Resources/app.asar/node_modules/@jini-ai/probe/import.js", source: 'export const mode = "import";' });
    write({ file: "Resources/app.asar/node_modules/@jini-ai/probe/require.cjs", source: 'exports.mode = "require";' });
    write({ file: "Resources/website/relative.js", source: 'export const relative = true;' });
    write({ file: "Resources/website-neighbour/node_modules/@jini-ai/probe/package.json", source: '{"main":"index.cjs"}' });
    write({ file: "Resources/website-neighbour/node_modules/@jini-ai/probe/index.cjs", source: 'exports.mode = "neighbour";' });
    write({ file: "node_modules/@jini-ai/absent/package.json", source: '{"main":"index.js"}' });
    write({ file: "node_modules/@jini-ai/absent/index.js", source: 'module.exports = "must not load";' });
    write({ file: "Resources/website/probe.js", source: `
      import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
      import { mode } from '@jini-ai/probe'; import { relative } from './relative.js';
      const require = createRequire(import.meta.url);
      assert.equal(mode, 'import'); assert.equal(require('@jini-ai/probe').mode, 'require');
      assert.equal(relative, true); assert.equal(typeof require('node:fs').readFileSync, 'function');
      await assert.rejects(import('@jini-ai/absent'), { code: 'ERR_MODULE_NOT_FOUND' });
      assert.throws(() => require('@jini-ai/absent'), { code: 'MODULE_NOT_FOUND' });
    ` });
    // A missing packaged dependency must fail even when a development install is an ancestor.
    const child = `import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
      import { installWebsiteSharedRuntime } from ${JSON.stringify(RUNTIME)};
      installWebsiteSharedRuntime(${JSON.stringify({ appPath, resourcesPath: resources })});
      const neighbour = createRequire(${JSON.stringify(path.join(resources, "website-neighbour/entry.cjs"))});
      assert.equal(neighbour('@jini-ai/probe').mode, 'neighbour');
      await import(${JSON.stringify(pathToFileURL(path.join(resources, "website/probe.js")).href)});`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test("Electron loads the runtime bootstrap before linking the existing main entry", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.main, "src/main/bootstrap.ts");
  const bootstrap = fs.readFileSync(new URL("./main/bootstrap.ts", import.meta.url), "utf8");
  assert.doesNotMatch(bootstrap, /import\s+[\s\S]*?from\s+["']\.\/index\.ts["']/);
  assert.ok(bootstrap.indexOf("installWebsiteSharedRuntime({") < bootstrap.indexOf('await import("./index.ts")'));
  assert.match(bootstrap, /if \(app\.isPackaged\)/);
});

test("the packaged resolver preserves builtin imports from a non-file module parent", t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "website non-file parent "));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const appPath = path.join(scratch, "Resources", "app.asar");
  const resourcesPath = path.dirname(appPath);
  fs.mkdirSync(appPath, { recursive: true });
  fs.writeFileSync(path.join(appPath, "package.json"), '{"type":"module"}');
  const dataModule = 'data:text/javascript,' + encodeURIComponent("export { readFileSync } from 'node:fs';");
  const child = `import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { installWebsiteSharedRuntime } from ${JSON.stringify(RUNTIME)};
    const hook = installWebsiteSharedRuntime(${JSON.stringify({ appPath, resourcesPath })});
    try {
      const fromData = await import(${JSON.stringify(dataModule)});
      assert.equal(fromData.readFileSync, readFileSync);
      assert.equal(fromData.readFileSync(${JSON.stringify(path.join(appPath, "package.json"))}, 'utf8'), '{"type":"module"}');
    } finally { hook.deregister(); }`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
