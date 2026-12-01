import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

/** Exercise the shipping .js decisions without changing or copying over the source tree.
 * Relative imports still use their real source dependencies; only this module is compiled. */
async function compiledRuntime({ t, name }: { t: TestContext; name: string }) {
  const work = path.join(process.cwd(), "work");
  await mkdir(work, { recursive: true });
  const root = await mkdtemp(path.join(work, "compiled-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceUrl = new URL(`../${name}.ts`, import.meta.url);
  const emitted = ts.transpileModule(await readFile(sourceUrl, "utf8"), {
    fileName: fileURLToPath(sourceUrl),
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      inlineSourceMap: true, inlineSources: true, sourceRoot: path.dirname(fileURLToPath(sourceUrl)) },
  }).outputText;
  const code = emitted.replace(/from (["'])(\.[^"']+)\1/g, (_match, quote: string, specifier: string) =>
    `from ${quote}${new URL(specifier.replace(/\.js$/, ".ts"), sourceUrl).href}${quote}`);
  const file = path.join(root, "apps/website/src/server/runtime/lifecycle", `${name}.js`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, code);
  return { module: await import(pathToFileURL(file).href), root, file };
}

test("compiled daemon launch uses the compiled inbound entry without development preloads", async t => {
  const previousEnv = process.env;
  process.env = { ...previousEnv };
  delete process.env.TOVU_LOCAL_SITE_OWNER_PID;
  t.after(() => { process.env = previousEnv; });
  const compiled = await compiledRuntime({ t, name: "daemon-supervisor" });
  const runtime = compiled.module as typeof import("../daemon-supervisor.js");
  const expected = path.join(compiled.root, "apps/website/src/server/inbound/assistant/agent-daemon-server.js");
  assert.equal(runtime.resolveDaemonScriptPath(), expected);
  const launches: { command: string; args: readonly string[] }[] = [];
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  t.after(() => { child.stdout.end(); child.stderr.end(); });
  const ports = runtime.createRealDaemonProcessPorts({ workspaceId: "compiled", siteDir: compiled.root, daemonPortOverride: "4891" }, {
    spawn: ({ command, args }) => { launches.push({ command, args }); return child as unknown as ChildProcess; },
  });
  ports.spawnDaemonProcess();
  assert.deepEqual(launches, [{ command: process.execPath, args: ["--optimize-for-size", expected, "--workspace", "compiled"] }]);
});

test("compiled local sites launch the compiled child and share one disposable build root across launches", async t => {
  const compiled = await compiledRuntime({ t, name: "local-site-process" });
  const runtime = compiled.module as typeof import("../local-site-process.js");
  const siteDir = path.join(compiled.root, "sites/alpha");
  await mkdir(siteDir, { recursive: true });
  await writeFile(path.join(siteDir, "config.json"), JSON.stringify({ name: "alpha" }));
  await writeFile(path.join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: "compiled-alpha", templateId: "blank",
    templateVersion: "1", schemaTag: "test", schemaVersion: 0, createdAt: "2026-11-30" }));
  const launches: { args: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
  const children: Array<EventEmitter & { stdout: PassThrough; stderr: PassThrough }> = [];
  const port = runtime.createLocalSiteProcessPort({ switcherBase: compiled.root }, {
    env: { TOVU_SITES_HOME: path.join(compiled.root, "sites"), TOVU_DISABLE_DEV_TLS: "1", TOVU_DEV_WARM_SITES: "1", TOVU_DEV_TSX_CLI: "/unused/tsx" },
    processOptions: { spawn: ({ args, options }) => {
      launches.push({ args, env: options.env });
      const child = Object.assign(new EventEmitter(), { pid: 987654321, stdout: new PassThrough(), stderr: new PassThrough() });
      children.push(child); return child as unknown as ChildProcess;
    } },
  });
  t.after(async () => { for (const child of children) { child.stdout.end(); child.stderr.end(); } await port.dispose!(); });
  await port.launch({ name: "alpha", port: 4893, daemonPort: 4894 });
  await port.launch({ name: "alpha", port: 4895, daemonPort: 4896 });
  const expected = fileURLToPath(new URL("../../../platform/site-dir/local-site-child.js", pathToFileURL(compiled.file)));
  assert.deepEqual(launches.map(launch => launch.args), [[expected], [expected]]);
  assert.deepEqual(launches.map(launch => launch.env?.PORT), ["4893", "4895"]);
  assert.deepEqual(launches.map(launch => launch.env?.TOVU_LOCAL_SITE_WATCH), [undefined, undefined]);
  assert.equal(launches[0].env?.TOVU_LOCAL_ADMIN_BUILD_ROOT, launches[1].env?.TOVU_LOCAL_ADMIN_BUILD_ROOT);
  const buildRoot = launches[0].env?.TOVU_LOCAL_ADMIN_BUILD_ROOT;
  assert.equal(typeof buildRoot, "string");
  assert.equal((await stat(buildRoot!)).isDirectory(), true);
  await port.dispose!();
  await assert.rejects(stat(buildRoot!), { code: "ENOENT" });
});
