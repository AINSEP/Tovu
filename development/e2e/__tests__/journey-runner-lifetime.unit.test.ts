import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pickFreePort } from "../../scripts/free-port.mjs";
import { isolatedJourneyWebServers, type IsolatedJourneySite } from "../support/isolated-journey-site.js";

const root = path.resolve(import.meta.dirname, "../../..");
const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");

async function writeJourney({ t, interrupted, ignoreTerm }: { t: TestContext; interrupted: boolean; ignoreTerm: boolean }) {
  const runtimeDir = mkdtempSync(path.join(import.meta.dirname, ".journey-runner-"));
  t.after(() => rmSync(runtimeDir, { recursive: true, force: true }));
  const port = await pickFreePort({ start: 24_400, span: 1_000 });
  assert.ok(port, "the journey fixture needs a free port");
  const url = "http://127.0.0.1:" + port;
  const marker = path.basename(runtimeDir);
  const cliEntry = path.join(runtimeDir, "fixture-server.mjs");
  const manifestPath = path.join(runtimeDir, "boot.json");
  const config = path.join(runtimeDir, "playwright.config.mjs");
  const site: IsolatedJourneySite = {
    suite: "runner-lifetime", ownerPid: process.pid, runtimeDir, siteDir: runtimeDir,
    manifestPath, apiURL: url, adminURL: url, ports: { api: port, admin: port, daemon: port },
    database: "sqlite", runtime: "default", storageState: "",
    packaged: { executablePath: process.execPath, payloadRoot: runtimeDir, cliEntry, version: "fixture" },
  };
  // Exercise the real packaged launcher and its child without building or signing in to a site.
  writeFileSync(cliEntry, [
    'import { createServer } from "node:http";',
    'if (process.argv[2] === "serve") {',
    ignoreTerm ? '  process.on("SIGTERM", () => {});' : "",
    `  createServer((_, res) => res.end("journey:" + process.pid + ":" + ${JSON.stringify(marker)}))`,
    '    .listen(Number(process.argv.at(-1)), "127.0.0.1");',
    '}',
  ].join("\n"));
  writeFileSync(manifestPath, JSON.stringify({ site, env: {} }));
  writeFileSync(config, "export default " + JSON.stringify({
    testDir: runtimeDir, testMatch: "lifetime.spec.mjs", reporter: "dot",
    outputDir: path.join(runtimeDir, "output"), webServer: isolatedJourneyWebServers({ site }),
  }));
  const body = interrupted ? "await new Promise(() => {});" : "";
  writeFileSync(path.join(runtimeDir, "lifetime.spec.mjs"),
    'import { test } from "@playwright/test"; test("fixture", async () => { ' + body + ' });');
  return { config, url, marker };
}

async function serverPid({ url, marker }: { url: string; marker: string }): Promise<number | null | undefined> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    const body = await response.text();
    assert.match(body, /^journey:[1-9]\d*:[^:]+$/);
    assert.equal(body.slice(body.lastIndexOf(":") + 1), marker);
    return Number(body.split(":")[1]);
  } catch (error) {
    const code = (error as Error).cause as NodeJS.ErrnoException | undefined;
    if (code?.code === "ECONNREFUSED") return null;
    // A shutdown can reset an in-flight probe. Only a fresh refusal proves closure.
    if (code?.code === "UND_ERR_SOCKET" || code?.code === "ECONNRESET") return undefined;
    throw error;
  }
}

async function waitForServer({ url, marker, serving, ignoreTerm = false }: { url: string; marker: string; serving: boolean; ignoreTerm?: boolean }): Promise<number | null> {
  const deadline = Date.now() + (serving ? 15_000 : ignoreTerm ? 8_000 : 5_000);
  while (Date.now() < deadline) {
    const pid = await serverPid({ url, marker });
    if (pid !== undefined && (pid !== null) === serving) return pid;
    await delay(50);
  }
  assert.fail(serving ? "The journey web server did not start." : "The journey web server still answered after Playwright exited.");
}

for (const scenario of ["finishes", "is killed", "is killed while the child ignores SIGTERM"]) {
  const interrupted = scenario !== "finishes";
  const ignoreTerm = scenario.endsWith("SIGTERM");
  test("the journey web server stops after Playwright " + scenario, { timeout: 30_000 }, async t => {
    const { config, url, marker } = await writeJourney({ t, interrupted, ignoreTerm });
    const runner = spawn(process.execPath, [cli, "test", "--config", config], { cwd: root, stdio: "ignore" });
    const exited = once(runner, "exit");
    t.after(async () => {
      runner.kill("SIGKILL");
      const pid = await serverPid({ url, marker });
      if (pid && await serverPid({ url, marker }) === pid) {
        try { process.kill(pid, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
    });
    if (interrupted) {
      await waitForServer({ url, marker, serving: true });
      assert.ok(runner.kill("SIGKILL"));
      assert.deepEqual(await exited, [null, "SIGKILL"]);
    } else {
      assert.deepEqual(await exited, [0, null]);
    }
    await waitForServer({ url, marker, serving: false, ignoreTerm });
  });
}
