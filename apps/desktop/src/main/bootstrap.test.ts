import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import test from "node:test";

const BOOTSTRAP = new URL("./bootstrap.ts", import.meta.url).href;

function writeModule({ root, relative, source }: { root: string; relative: string; source: string }, _optional = {}): string {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
  return target;
}

test("bootstrap installs packaged resolution before main links and preserves development resolution", t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desktop bootstrap ")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, "Resources");
  const appPath = path.join(resourcesPath, "app.asar");
  writeModule({ root, relative: "Resources/app.asar/package.json", source: '{"type":"module"}' });
  for (const [location, owner] of [["app.asar", "shell"], ["website", "website"]]) {
    const pkg = `Resources/${location}/node_modules/@jini-ai/probe`;
    writeModule({ root, relative: `${pkg}/package.json`, source: '{"type":"module","exports":"./index.js"}' });
    writeModule({ root, relative: `${pkg}/index.js`, source: `export const owner = ${JSON.stringify(owner)};` });
  }
  const probe = writeModule({ root, relative: "Resources/website/probe-main.mjs", source:
    "import { owner } from '@jini-ai/probe'; globalThis.bootstrapObservedOwner = owner;" });
  for (const isPackaged of [false, true]) {
    // Electron is the host boundary. The main probe imports a real package to expose resolver order.
    const electron = "data:text/javascript," + encodeURIComponent(`export const app = {
      isPackaged: ${isPackaged}, getAppPath() { globalThis.appPathReads++; return ${JSON.stringify(appPath)}; }
    };`);
    const child = `import assert from 'node:assert/strict'; import { registerHooks } from 'node:module';
      globalThis.appPathReads = 0;
      Object.defineProperty(process, 'resourcesPath', { value: ${JSON.stringify(resourcesPath)}, configurable: true });
      const host = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === 'electron') return { url: ${JSON.stringify(electron)}, shortCircuit: true };
        if (specifier === './index.ts' && context.parentURL === ${JSON.stringify(BOOTSTRAP)})
          return { url: ${JSON.stringify(pathToFileURL(probe).href)}, shortCircuit: true };
        return nextResolve(specifier, context);
      } });
      try {
        await import(${JSON.stringify(BOOTSTRAP)});
        assert.equal(globalThis.bootstrapObservedOwner, ${JSON.stringify(isPackaged ? "shell" : "website")});
        assert.equal(globalThis.appPathReads, ${isPackaged ? 1 : 0});
      } finally { host.deregister(); }`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8" });
    assert.equal(run.status, 0, `${isPackaged ? "packaged" : "development"}: ${run.stderr}`);
  }
});
