import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

const script = fileURLToPath(new URL("../../../../../../../packages/sdk/scripts/runtime-adoption-witness.mjs", import.meta.url));
const resolver = fileURLToPath(new URL("../../../../features/plugin-runtime/sdk-resolver.ts", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../../../../../", import.meta.url));
const coverageDir = mkdtempSync(path.join(tmpdir(), "sdk-witness-coverage-"));
after(() => rmSync(coverageDir, { recursive: true, force: true }));

function runWitness({ resolverPath, runtimeRoot = path.dirname(resolverPath) }: { resolverPath: string; runtimeRoot?: string }, { tempDir }: { tempDir?: string } = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", script, "--resolver", resolverPath, "--runtime-root", runtimeRoot], {
    encoding: "utf8", timeout: 30_000, env: {
      ...childProcessCoverageEnv(coverageDir), ...(tempDir ? { TMPDIR: tempDir, TMP: tempDir, TEMP: tempDir } : {}),
    },
  });
}

test("SDK adoption witness checks the real host destination, both aliases and the frozen plugin ABI", () => {
  const child = runWitness({ resolverPath: resolver, runtimeRoot: repoRoot });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.status, "passed");
  assert.equal(result.runtimeSdkVersion, "0.1.0");
  assert.equal(result.packageVersion, "0.1.0");
  assert.equal(result.sdkRange, "^0.1.0");
  assert.deepEqual(result.specifiers, ["@jini-ai/plugin-sdk", "@tovu/sdk"]);
  assert.equal(result.hook, "content.entry.beforeSave");
  assert.equal(result.priority, -7);
  assert.equal(result.deepImportsBlocked, true);
});

/** Fake host boundary, real Jini resolver: it can intentionally omit an alias without mocking the witness. */
async function writeHost({ root, specifiers }: { root: string; specifiers: string[] }, { resolvedSdkPath }: { resolvedSdkPath?: string } = {}) {
  const sdk = path.join(root, "sdk", "dist", "index.mjs");
  const sdkDestination = resolvedSdkPath ?? sdk;
  const sdkUrl = pathToFileURL(sdkDestination).href;
  await mkdir(path.dirname(sdk), { recursive: true });
  await writeFile(path.join(root, "sdk", "package.json"), JSON.stringify({ name: "@tovu/sdk", version: "0.1.0" }));
  // Use the real public SDK; importing the fixture must still be pinned to the default host path.
  const actualSdk = new URL("../../../../../../../packages/sdk/src/index.ts", import.meta.url).href;
  await writeFile(sdk, `export * from ${JSON.stringify(actualSdk)};`);
  const resolverPath = path.join(root, "sdk-resolver.mjs");
  await writeFile(resolverPath, `
    import { registerPluginSdkResolver as register } from ${JSON.stringify(import.meta.resolve("@jini-ai/plugins/runtime/sdk-resolver"))};
    export const resolveDefaultSdkModulePath = () => ${JSON.stringify(sdkDestination)};
    export const registerPluginSdkResolver = () => register({ sdkModulePath: ${JSON.stringify(sdkUrl)}, sdkSpecifiers: ${JSON.stringify(specifiers)} });
  `);
  await writeFile(path.join(root, "host-binding.mjs"), 'export const pluginHostBinding = { pluginSdkBinding: { runtimeSdkVersion: "0.1.0" } };');
  return resolverPath;
}

test("SDK adoption witness refuses a resolver that lets a plugin-local package shadow either alias", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sdk-witness-missing-alias-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const specifiers of [["@jini-ai/plugin-sdk"], ["@tovu/sdk"]]) {
    const resolverPath = await writeHost({ root, specifiers });
    const child = runWitness({ resolverPath });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "", "a refused witness must never print a passing report");
    assert.match(child.stderr, /SDK adoption witness failed/);
    assert.match(child.stderr, /host SDK/);
  }
});

test("SDK adoption witness refuses host ABI drift even when both imports still work", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sdk-witness-abi-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resolverPath = await writeHost({ root, specifiers: ["@jini-ai/plugin-sdk", "@tovu/sdk"] });
  await writeFile(path.join(root, "host-binding.mjs"), 'export const pluginHostBinding = { pluginSdkBinding: { runtimeSdkVersion: "0.2.0" } };');
  const child = runWitness({ resolverPath });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /host SDK ABI must remain 0\.1\.0/);
});

test("SDK adoption witness requires an explicit runtime resolver", () => {
  const child = spawnSync(process.execPath, [script], {
    encoding: "utf8", timeout: 10_000, env: childProcessCoverageEnv(coverageDir),
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /--resolver/);
});

test("SDK adoption witness refuses a staged SDK package version that differs from the host ABI", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sdk-witness-package-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resolverPath = await writeHost({ root, specifiers: ["@jini-ai/plugin-sdk", "@tovu/sdk"] });
  await writeFile(path.join(root, "sdk", "package.json"), JSON.stringify({ name: "@tovu/sdk", version: "0.2.0" }));
  const child = runWitness({ resolverPath });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /SDK package version must match the host ABI 0\.1\.0/);
});

test("SDK adoption witness removes its temporary plugin after success and after an import refusal", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sdk-witness-cleanup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const specifiers of [["@jini-ai/plugin-sdk", "@tovu/sdk"], ["@tovu/sdk"]]) {
    const resolverPath = await writeHost({ root, specifiers });
    const child = runWitness({ resolverPath }, { tempDir: root });
    assert.equal(child.error, undefined);
    assert.equal(child.status, specifiers.length === 2 ? 0 : 1, child.stderr);
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith("tovu-sdk-adoption-")), []);
  }
});

test("SDK adoption witness refuses a staged resolver that falls back to an SDK outside the runtime", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "sdk-witness-fallback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resolverPath = await writeHost({ root, specifiers: ["@jini-ai/plugin-sdk", "@tovu/sdk"] });
  const runtimeRoot = path.join(root, "staged");
  await mkdir(runtimeRoot);
  await symlink(path.join(root, "sdk"), path.join(runtimeRoot, "sdk"), "junction");
  for (const resolvedSdkPath of [undefined, path.join(runtimeRoot, "sdk", "dist", "index.mjs")]) {
    await writeHost({ root, specifiers: ["@jini-ai/plugin-sdk", "@tovu/sdk"] }, { resolvedSdkPath });
    const child = runWitness({ resolverPath, runtimeRoot });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /host SDK must resolve inside the selected runtime root/);
  }
});
