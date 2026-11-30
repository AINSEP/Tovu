#!/usr/bin/env node
// owner decision 2026-11-30: ship the local gate's safeguards without machine-local dependencies.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { constants, loadavg, platform, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export function gateOptions({ args, env }, _optional = {}) {
  const hasTimeout = args[0] === "--timeout";
  const timeout = hasTimeout ? Number(args[1]) : 600;
  const command = args.slice(hasTimeout ? 2 : 0);
  validateTimeout({ timeout });
  if (!command.length || !command[0]) throw new Error("The gate requires a command");
  const minFree = Number(env.GATE_MIN_FREE_GB ?? 2.5);
  const maxLoad = Number(env.GATE_MAX_LOAD ?? 50);
  validateThresholds({ minFree, maxLoad });
  return { timeout, command, minFree, maxLoad, root: env.GATE_SLOT_ROOT || path.join(tmpdir(), "tovu-test-slots") };
}

function validateTimeout({ timeout }, _optional = {}) {
  if (!Number.isInteger(timeout) || timeout < 1 || timeout * 1000 > 2147483647) {
    throw new Error("The gate timeout must be a positive number of whole seconds within the timer limit");
  }
}

function validateThresholds({ minFree, maxLoad }, _optional = {}) {
  if (!Number.isFinite(minFree) || minFree < 0) throw new Error("The gate memory threshold must be zero or greater");
  if (!Number.isFinite(maxLoad) || maxLoad <= 0) throw new Error("The gate load threshold must be greater than zero");
}

export function linuxFreeGb({ text }, _optional = {}) {
  const fields = new Map([...text.matchAll(/^(\w+):\s+(\d+) kB/gm)].map((match) => [match[1], Number(match[2])]));
  const available = fields.get("MemAvailable") ??
    ((fields.get("MemFree") ?? 0) + (fields.get("Buffers") ?? 0) + (fields.get("Cached") ?? 0));
  if (!(available > 0)) throw new Error("The gate could not read available memory");
  return available / 1048576;
}

export function darwinFreeGb({ text }, _optional = {}) {
  const pageSize = Number(text.match(/page size of (\d+) bytes/)?.[1]);
  const pages = ["free", "inactive", "speculative"].reduce((sum, name) =>
    sum + Number(text.match(new RegExp(`Pages ${name}:\\s+(\\d+)`))?.[1] ?? 0), 0);
  if (!(pageSize > 0) || !(pages > 0)) throw new Error("The gate could not read available memory");
  return pages * pageSize / 1073741824;
}

function resources(_required, _optional = {}) {
  let freeGb;
  if (platform() === "linux") freeGb = linuxFreeGb({ text: readFileSync("/proc/meminfo", "utf8") });
  else if (platform() === "darwin") {
    const result = spawnSync("vm_stat", [], { encoding: "utf8" });
    if (result.error || result.status !== 0) throw new Error("The gate could not read available memory");
    freeGb = darwinFreeGb({ text: result.stdout });
  } else throw new Error("The test gate supports Linux and macOS");
  return { freeGb, load: loadavg()[0] };
}

function claimSlot({ root }, _optional = {}) {
  for (let slot = 1; slot <= 3; slot++) {
    const directory = path.join(root, `slot${slot}`);
    try { mkdirSync(directory); return directory; }
    catch (error) { if (error?.code !== "EEXIST") throw new Error("The gate could not claim a test slot"); }
  }
  return undefined;
}

function releaseSlot({ directory }, _optional = {}) {
  // Only remove the exact empty slot acquired by this invocation; never reclaim another run's slot.
  try { rmdirSync(directory); }
  catch { throw new Error("The gate could not release its test slot"); }
}

export async function acquireSlot({ options, signal }, { readResources = resources, pause = delay } = {}) {
  mkdirSync(options.root, { recursive: true });
  while (!signal.aborted) {
    const directory = claimSlot({ root: options.root });
    if (directory) {
      let admitted = false;
      try {
        const current = readResources({});
        admitted = current.freeGb >= options.minFree && current.load < options.maxLoad;
        if (admitted) return directory;
      } finally { if (!admitted) releaseSlot({ directory }); }
    }
    await pause(10000, undefined, { signal });
  }
  throw new Error("The test gate was interrupted");
}

function killGroup({ child }, _optional = {}) {
  if (!child.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); }
  catch (error) { if (error?.code !== "ESRCH") throw new Error("The gate could not stop the test process group"); }
}

export function runCommand({ options, env, signal }, _optional = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command[0], options.command.slice(1), {
      detached: true, stdio: "inherit",
      env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS || ""} --max-old-space-size=1536`.trim() },
    });
    let timedOut = false;
    const stop = () => { try { killGroup({ child }); } catch (error) { reject(error); } };
    const timer = setTimeout(() => {
      timedOut = true;
      process.stderr.write(`run-gated: timeout after ${options.timeout}s, killed process group\n`);
      stop();
    }, options.timeout * 1000);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.once("error", () => {
      process.stderr.write("run-gated: could not start the test command\n");
      clearTimeout(timer); signal.removeEventListener("abort", stop); resolve(127);
    });
    child.once("exit", (code, childSignal) => {
      clearTimeout(timer); signal.removeEventListener("abort", stop);
      resolve(timedOut ? 124 : code ?? 128 + (constants.signals[childSignal] ?? 1));
    });
  });
}

async function main(_required, _optional = {}) {
  const controller = new AbortController();
  let interrupted;
  const onInterrupt = () => { interrupted = 130; controller.abort(); };
  const onTerminate = () => { interrupted = 143; controller.abort(); };
  process.once("SIGINT", onInterrupt); process.once("SIGTERM", onTerminate);
  let directory;
  try {
    const options = gateOptions({ args: process.argv.slice(2), env: process.env });
    directory = await acquireSlot({ options, signal: controller.signal });
    const code = await runCommand({ options, env: process.env, signal: controller.signal });
    process.exitCode = interrupted ?? code;
    process.stdout.write(`rc=${process.exitCode}\n`);
  } catch {
    process.stderr.write("run-gated: command could not run; check gate arguments and host resources\n");
    process.exitCode = interrupted ?? 2;
  } finally {
    try { if (directory) releaseSlot({ directory }); }
    catch { process.stderr.write("run-gated: could not release the test slot\n"); process.exitCode = 2; }
    process.removeListener("SIGINT", onInterrupt); process.removeListener("SIGTERM", onTerminate);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main({});
