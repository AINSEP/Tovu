#!/usr/bin/env node
/** Model-free macOS release smoke using the real packaged Electron sites-home boot and preload. */
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron as electron, type ElectronApplication } from "playwright";
import { withIsolatedSmokeTargets } from "../src/packaged-gate-isolation.ts";
import { resolveSmokeTargets } from "../src/smoke-native.ts";

type Runner = { daemonOnline(): Promise<boolean>; chatStart(input: { prompt: string; subscriptionId: string; agentId: string }): Promise<{ runId: string }> };
type Evidence = { url: string; pid: number };

async function startRuns({ app }: { app: ElectronApplication }, _optional = {}): Promise<string[]> {
  const page = await app.firstWindow({ timeout: 45_000 });
  await page.waitForFunction(async () => (globalThis as unknown as { tovuRunner?: Runner }).tovuRunner?.daemonOnline(), undefined, { timeout: 20_000 });
  return page.evaluate(async () => {
    const runner = (globalThis as unknown as { tovuRunner: Runner }).tovuRunner;
    const turns = await Promise.all(["smoke-one", "smoke-two"].map(subscriptionId =>
      runner.chatStart({ agentId: "claude", prompt: "Packaged embedded bridge smoke", subscriptionId })));
    return turns.map(({ runId }) => runId);
  });
}

async function evidenceFor({ root, runId }: { root: string; runId: string }, _optional = {}): Promise<Evidence> {
  assert.match(runId, /^[a-z0-9-]+$/i);
  const file = path.join(root, `${runId}.json`);
  for (let attempt = 0; attempt < 120; attempt++) {
    try { return JSON.parse(await readFile(file, "utf8")) as Evidence; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    await delay(250);
  }
  assert.fail("a run never proved the three bridge routes");
}

async function smoke({ executablePath, directory }: { executablePath: string; directory: string }, _optional = {}): Promise<void> {
  const home = path.join(directory, "embedded-smoke-home");
  const bin = path.join(home, "bin");
  await mkdir(bin, { recursive: true });
  const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
  const fixture = fileURLToPath(new URL("./fixtures/embedded-chat-claude.mjs", import.meta.url));
  await writeFile(path.join(bin, "claude"), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} ${quote(home)} "$@"\n`, { mode: 0o700 });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TOVU_DESKTOP_USER_DATA_DIR: path.join(home, "profile"),
    TOVU_DESKTOP_EMBEDDED_CHAT: "1", TOVU_AGENT_FULL_CLI_ACCESS: "0", TOVU_DESKTOP_DISABLE_UPDATER: "1" };
  const app = await electron.launch({ executablePath, cwd: directory, env, timeout: 45_000 });
  const child = app.process();
  const exited = new Promise<number | null>(resolve => child.once("exit", resolve));
  const evidence: Evidence[] = [];
  try {
    const runs = await startRuns({ app });
    assert.equal(new Set(runs).size, 2);
    for (const runId of runs) evidence.push(await evidenceFor({ root: home, runId }));
    assert.equal(new Set(evidence.map(item => item.url)).size, 1, "both live runs must share one embedded host");
    assert.equal(new Set(evidence.map(item => item.pid)).size, 2);
    for (const item of evidence) process.kill(item.pid, 0);
  } finally {
    await app.close();
  }
  assert.equal(await exited, 0, "Electron must quit cleanly after draining");
  for (const { pid, url } of evidence) {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "quit must stop the live CLI");
    await assert.rejects(fetch(`${url}/api/tools/search`, { signal: AbortSignal.timeout(2_000) }),
      (error: unknown) => error instanceof TypeError && (error.cause as NodeJS.ErrnoException | undefined)?.code === "ECONNREFUSED");
  }
}

try {
  assert.equal(process.platform, "darwin");
  const [option, value, extra] = process.argv.slice(2);
  assert.ok(option === undefined || (option === "--platform-dir" && value && !extra));
  const platformDir = path.resolve(value ?? "release");
  const targets = resolveSmokeTargets({ platformDir, entryNames: await readdir(platformDir) });
  await withIsolatedSmokeTargets({ targets, run: ({ targets: isolated, directory }) => smoke({ executablePath: isolated.executablePath, directory }) });
  console.log("smoke-packaged-embedded-chat: PASS (one host, three routes, quit drained)");
} catch {
  // Playwright or child errors can carry the file paths and environment of the smoke process.
  console.error("smoke-packaged-embedded-chat: the packaged boot, bridge probes, or quit drain failed");
  process.exitCode = 1;
}
