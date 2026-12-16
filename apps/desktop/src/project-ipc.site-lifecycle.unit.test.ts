import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLifecycleApi, createSiteLifecycleCtx, type OpenSiteEntry } from "./project-ipc.site-lifecycle.ts";
import { trackSite } from "./tracked-sites.ts";

function fixture(t: { after(fn: () => void): void }, rssQuietMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), "rss-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const siteDir = "/private/sites/story";
  const projectsPath = join(dir, "projects.json");
  trackSite({ beforeAddedRows: () => {}, projectsPath, siteDir });
  const warnings: string[] = [], requests: number[] = [];
  let now = 0, starts = 0;
  const server: OpenSiteEntry["server"] = { pid: 42, inspectRuns: async () => 2, async stopIfIdle(input = {}) {
    requests.push(input.rssQuietMs!);
    return false;
  } };
  const ctx = createSiteLifecycleCtx({
    deps: { projectsPath, openSites: new Map([[siteDir, { server }]]),
      serializer: { run: <T>({ fn }: { fn: () => T }) => fn() },
      warn: ({ message }: { message: string }) => { warnings.push(message); } },
    ports: { handleStart: async () => { starts++; }, handleStop: async () => {} },
    options: { now: () => now, rssQuietMs }, sleepMinutes: () => 0,
  });
  const api = createLifecycleApi({ ctx });
  const tick = (at: number, rssBytes = 1_600_000_000) => {
    now = at;
    const metrics = { rssBytes, cpuPercent: null, memoryWarning: false, cpuWarning: false };
    return api.maintain({ snapshot: { status: "available", sampledAt: now, pollIntervalMs: 5000,
      totalMemoryBytes: 8e9, approximate: true, total: metrics, app: { ...metrics, siteId: null, processes: [] },
      sites: [{ ...metrics, siteId: siteDir, processes: [{ ...metrics, pid: 42, ppid: 1, name: "node", role: "site-server" }] }] } });
  };
  return { tick, server, requests, warnings, starts: () => starts,
    exit: () => api.onServerExit({ siteDir, server, exit: { code: 89, signal: null } }),
    cancel: () => api.cancel({ siteDir }) };
}

test("high RSS warns once per episode with a path-free reason and requires five quiet minutes", async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.tick(120_000);
  await f.tick(299_999);
  assert.deepEqual(f.requests, []);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0]!, /story.*RSS.*1600000000.*limit.*1500000000.*active runs.*2/i);
  assert.doesNotMatch(f.warnings[0]!, /private/);
  await f.tick(300_000);
  assert.deepEqual(f.requests, [300_000]);
  await f.tick(310_000, 1);
  await f.tick(320_000);
  assert.equal(f.warnings.length, 2);
});

test("a drain that outlasts grace restarts once on exit unless explicitly cancelled", async t => {
  for (const cancel of [false, true]) {
    const f = fixture(t, 42_000);
    await f.tick(0);
    let calls = 0;
    f.server.stopIfIdle = async (input, options) => {
      assert.equal(input?.rssQuietMs, 42_000);
      calls++;
      options?.onAccepted?.();
      return false; // accepted, but the bounded exit wait expired
    };
    await f.tick(120_000);
    await f.tick(130_000);
    assert.equal(calls, 1);
    assert.equal(f.starts(), 0);
    if (cancel) f.cancel();
    f.exit();
    assert.equal(f.starts(), cancel ? 0 : 1);
  }
});

test("a refused memory stop leaves no restart intent on a later ordinary sleep", async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.tick(300_000);
  f.exit();
  assert.equal(f.starts(), 0);
});
