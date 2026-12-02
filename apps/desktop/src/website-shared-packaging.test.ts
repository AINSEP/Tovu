import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { assertWebsiteSharedJiniExternal, WEBSITE_SHARED_EXTERNALS } from "./website-shared-packaging.ts";

function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const resources = mkdtempSync(path.join(tmpdir(), "tovu-website-jini-"));
  t.after(() => rmSync(resources, { recursive: true, force: true }));
  const app = path.join(resources, "app.asar");
  const website = path.join(resources, "website");
  const pkg = path.join(app, "node_modules/@jini-ai/diagnostics");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(website);
  writeFileSync(path.join(app, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(website, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ type: "module", exports: { import: "./index.js", require: "./wrong.cjs" } }));
  writeFileSync(path.join(pkg, "index.js"), "export class ClientFacingError extends Error {}");
  writeFileSync(path.join(pkg, "wrong.cjs"), "throw new Error('the import condition was lost')");
  return { resources, app, website };
}

test("SI: the staged website bundle keeps Jini classes external", async t => {
  const { app } = fixture({ t });
  const result = await build({
    absWorkingDir: app, stdin: { contents: 'export { ClientFacingError } from "@jini-ai/diagnostics";', resolveDir: app },
    bundle: true, platform: "node", format: "esm", write: false, external: WEBSITE_SHARED_EXTERNALS,
  });
  const output = result.outputFiles[0]!.text;
  assert.doesNotMatch(output, /node_modules\/@jini-ai\//);
  assert.match(output, /from "@jini-ai\/diagnostics"/);
  const stage = readFileSync(new URL("../scripts/stage-website-shared.ts", import.meta.url), "utf8");
  assert.match(stage, /external: WEBSITE_SHARED_EXTERNALS/);
});

test("SI: a sibling website import shares the shell class and import conditions", t => {
  const { resources, app, website } = fixture({ t });
  writeFileSync(path.join(website, "shared.js"), 'export { ClientFacingError } from "@jini-ai/diagnostics";');
  const hook = new URL("./website-shared-packaging.ts", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { registerWebsiteSharedJiniResolution } from ${JSON.stringify(hook)};
    registerWebsiteSharedJiniResolution({ appRoot: new URL(${JSON.stringify(pathToFileURL(app + path.sep).href)}), websiteRoot: new URL(${JSON.stringify(pathToFileURL(website + path.sep).href)}) });
    const shell = await import('./app.asar/node_modules/@jini-ai/diagnostics/index.js');
    const shared = await import('./website/shared.js');
    assert.equal(shared.ClientFacingError, shell.ClientFacingError);
    assert.ok(new shared.ClientFacingError('test') instanceof shell.ClientFacingError);
    await assert.rejects(import('@jini-ai/diagnostics'), { code: 'ERR_MODULE_NOT_FOUND' });
  `;
  const entry = path.join(resources, "check.mjs");
  writeFileSync(entry, script);
  const result = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("SI: the packaged entry registers resolution before loading the main graph", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.main, "src/main/bootstrap.ts");
  const bootstrap = readFileSync(new URL("./main/bootstrap.ts", import.meta.url), "utf8");
  assert.ok(bootstrap.indexOf("registerWebsiteSharedJiniResolution({") < bootstrap.indexOf('await import("./index.ts")'));
  assert.doesNotMatch(bootstrap, /from ["']\.\/index\.ts["']/);
});

test("SI: external Jini imports from shared website bindings ship as production dependencies", () => {
  const desktop = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../../../package-lock.json", import.meta.url), "utf8"));
  for (const name of ["@jini-ai/cms", "@jini-ai/commerce", "@jini-ai/http-kit", "@jini-ai/plugins"]) {
    assert.ok(desktop.dependencies[name], name);
    assert.equal(lock.packages["apps/desktop"].dependencies[name], desktop.dependencies[name], name);
    assert.ok(lock.packages[`node_modules/${name}`], name);
  }
});

test("SI: the package check refuses an inlined Jini bundle in Resources/website", t => {
  const { website } = fixture({ t });
  writeFileSync(path.join(website, "shared.ts"), '// node_modules/@jini-ai/diagnostics/dist/index.js\nclass ClientFacingError {}');
  assert.throws(() => assertWebsiteSharedJiniExternal({ websiteRoot: website }), /Jini code was bundled into the shared website files/);
  writeFileSync(path.join(website, "shared.ts"), 'export { ClientFacingError } from "@jini-ai/diagnostics";');
  assert.doesNotThrow(() => assertWebsiteSharedJiniExternal({ websiteRoot: website }));
});
