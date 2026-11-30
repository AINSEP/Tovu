#!/usr/bin/env node
/** Tovu-specific SDK adoption check. Run in a fresh Node process with the selected runtime's resolver. */
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SPECIFIERS = ["@jini-ai/plugin-sdk", "@tovu/sdk"]; // legacy alias: the host must retain both.

function check({ condition, message }, _optional = {}) {
  if (!condition) throw new Error(message);
}

function readRuntime({ args }, _optional = {}) {
  check({ condition: args.length === 4 && args[0] === "--resolver" && args[1]?.trim() && args[2] === "--runtime-root" && args[3]?.trim(),
    message: "Pass --resolver <Tovu sdk-resolver.ts or staged sdk-resolver.js> --runtime-root <checkout or payload>; source requires Node --import tsx." });
  const url = args[1].startsWith("file:") ? new URL(args[1]) : pathToFileURL(path.resolve(args[1]));
  check({ condition: url.protocol === "file:", message: "The Tovu resolver must be a local file module." });
  return { resolverUrl: url, runtimeRoot: path.resolve(args[3]) };
}

/** A payload nested in a checkout must not pass by finding the checkout's missing staged SDK. */
async function checkSdkDestination({ sdkUrl, runtimeRoot }, _optional = {}) {
  const relative = path.relative(await realpath(runtimeRoot), await realpath(fileURLToPath(sdkUrl)));
  check({ condition: relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    message: "The host SDK must resolve inside the selected runtime root; check for missing staged files or symlinks into the checkout." });
}

async function plantShadows({ root }, _optional = {}) {
  for (const name of SPECIFIERS) {
    const directory = path.join(root, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, type: "module", exports: { ".": "./index.mjs" } }));
    // A missing resolver alias must load this different function and fail the host identity check.
    await writeFile(path.join(directory, "index.mjs"), "export const definePlugin = definition => ({ definition });\n");
  }
}

async function preparePlugin({ root }, _optional = {}) {
  await plantShadows({ root });
  const directory = path.join(root, "plugins", "sdk-witness", "0.1.0", "server");
  await mkdir(directory, { recursive: true });
  const entry = path.join(directory, "index.mjs");
  await writeFile(entry, await readFile(new URL("./fixtures/adoption-plugin.mjs", import.meta.url)));
  const manifest = { id: "sdk-witness", version: "0.1.0", sdkRange: "^0.1.0" };
  await writeFile(path.join(directory, "..", "jini.plugin.json"), JSON.stringify(manifest));
  return { entry, manifest };
}

/** The backing workspace package keeps its name and ABI when its implementation moves to Jini. */
async function checkPackageVersion({ sdkUrl, runtimeSdkVersion }, _optional = {}) {
  const manifest = JSON.parse(await readFile(new URL("../package.json", sdkUrl), "utf8"));
  check({ condition: manifest.name === "@tovu/sdk" && manifest.version === runtimeSdkVersion,
    message: "The bundled SDK package version must match the host ABI 0.1.0; check the selected runtime's SDK staging." });
  return manifest.version;
}

async function checkRuntime({ resolverUrl, runtimeRoot, root }, _optional = {}) {
  const resolver = await import(resolverUrl.href);
  // No SDK override: this is the same default resolution the selected runtime uses at boot.
  resolver.registerPluginSdkResolver();
  const sdkPath = resolver.resolveDefaultSdkModulePath();
  const sdkUrl = sdkPath.startsWith("file:") ? new URL(sdkPath) : pathToFileURL(sdkPath);
  await checkSdkDestination({ sdkUrl, runtimeRoot });
  const hostSdk = await import(sdkUrl.href);
  const extension = path.extname(fileURLToPath(resolverUrl));
  const binding = await import(new URL(`./host-binding${extension}`, resolverUrl).href);
  const runtimeSdkVersion = binding.pluginHostBinding.pluginSdkBinding.runtimeSdkVersion;
  check({ condition: runtimeSdkVersion === "0.1.0", message: "The host SDK ABI must remain 0.1.0 for saved plugins declaring sdkRange ^0.1.0." });
  const packageVersion = await checkPackageVersion({ sdkUrl, runtimeSdkVersion });
  const { entry, manifest } = await preparePlugin({ root });
  const plugin = await import(pathToFileURL(entry).href);
  const contract = plugin.checkPluginContract({ hostSdk });
  await plugin.checkDeepImports({});
  return { status: "passed", resolver: resolverUrl.href, sdk: sdkUrl.href, runtimeSdkVersion, packageVersion,
    sdkRange: manifest.sdkRange, specifiers: SPECIFIERS, ...contract, deepImportsBlocked: true };
}

/** Own the fixture lifetime; no site or installed plugin directory is ever touched. */
async function main({ args }, _optional = {}) {
  const runtime = readRuntime({ args });
  const root = await mkdtemp(path.join(tmpdir(), "tovu-sdk-adoption-"));
  try { return await checkRuntime({ ...runtime, root }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

try {
  const result = await main({ args: process.argv.slice(2) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`SDK adoption witness failed: ${error instanceof Error ? error.message : "the selected runtime could not be inspected"}\n`);
  process.exitCode = 1;
}
