/**
 * @file Behaviour tests for `profile-storage.ts`: the profile's retirement ledger, partition
 * interlock, cache maintenance and boot partition pass, bound to this launch's `userData` and
 * `sessionData`. The evidence lookup, the presence directory and the token format are the real
 * modules; the ledger, the interlock, the cache binders and the boot pass are captured so their
 * ports can be driven.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { mock, test } from "node:test";
import * as partitions from "@jini-ai/desktop-host/electron/partitions";
import { presenceDirPath } from "@jini-ai/desktop-host/shell/instance-presence";
import { withFileLock } from "@jini-ai/platform/fs";
import * as cachePolicy from "./desktop-cache-policy.ts";
import * as partitionPass from "./desktop-partition-pass.ts";
import { sitePartition } from "../../desktop-auth.ts";
import { desktopJsonFile } from "../../durable-json-file.ts";
import { sitesFilePath } from "../../tracked-sites.ts";

type Ports = Record<string, unknown>;
const fn = (ports: Ports, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...input: unknown[]) => unknown;
};
const captured: { retirement?: Ports; partitions?: Ports; presence?: Ports; cache?: Ports; codeCache?: Ports; maintenance?: Ports; pass?: Ports } = {};
const invalidated: unknown[] = [];
const opened: unknown[] = [];
let registration: { state: string; reason?: string } = { state: "registered" };
const retirement = { port: { invalidate: (input: unknown, options: unknown) => invalidated.push([input, options]) }, ledger: { ledger: true } };
const interlock = {
  registerHolder: () => registration, readHoldersStrict: () => [], newToken: () => "token", isManaged: () => true,
};
const bootHook = { boot: true };
const session = { session: true };
const electron = {
  app: { getPath: (name: string) => `/profile/${name}`, getVersion: () => "0.1.46" },
  session,
};

mock.module("electron", { namedExports: electron });
mock.module(new URL("../../site-retirement.ts", import.meta.url).href, { namedExports: {
  bindDesktopRetirement: (input: Ports) => { captured.retirement = input; return retirement; },
} });
mock.module(new URL("../../desktop-partition-lock.ts", import.meta.url).href, { namedExports: {
  bindDesktopPartitions: (input: Ports) => { captured.partitions = input; return interlock; },
  nodePartitionFs: ({ fs: given }: { fs: unknown }) => ({ partitionFs: given }),
} });
mock.module("@jini-ai/desktop-host/electron/partitions", { namedExports: {
  ...partitions, presenceClaimSource: (input: Ports) => { captured.presence = input; return { claims: true }; },
} });
mock.module(new URL("./desktop-cache-policy.ts", import.meta.url).href, { namedExports: {
  ...cachePolicy,
  bindDesktopCachePolicy: (input: Ports) => { captured.cache = input; return { cache: true }; },
  bindDesktopCodeCache: (input: Ports) => { captured.codeCache = input; return { codeCache: true }; },
  desktopCacheMaintenance: (input: Ports) => {
    captured.maintenance = input;
    return { open: async (request: unknown) => { opened.push(request); }, boot: bootHook };
  },
  measureTreeBytes: async ({ path: dir }: { path: string }) => (dir === "/sites/bakery" ? 2048 : 0),
} });
mock.module(new URL("./desktop-partition-pass.ts", import.meta.url).href, { namedExports: {
  ...partitionPass, runDesktopPartitionPass: async (input: Ports) => { captured.pass = input; return { report: "pass-1" }; },
} });

const { bindProfileStorage, newPartitionToken } = await import("./profile-storage.ts");

let siteDirs = ["/sites/bakery"];
const storage = bindProfileStorage({ listSiteDirs: () => siteDirs });
const bound = () => captured.partitions ?? assert.fail("the partition interlock was not bound");

test("partition tokens are 128-bit hex, so an aside folder reads as `<partition>.<hex>`", () => {
  assert.match(newPartitionToken(), /^[0-9a-f]{32}$/);
  assert.notEqual(newPartitionToken(), newPartitionToken());
});

test("the profile has one retirement ledger, bound to this launch's userData, sessionData and version", () => {
  const input = captured.retirement ?? assert.fail("the retirement ledger was not bound");
  assert.equal(input.userDataDir, "/profile/userData");
  assert.equal(input.sessionDataDir, "/profile/sessionData");
  assert.equal(input.eraseVersion, "0.1.46");
  assert.equal(input.partitionFor, sitePartition);
  assert.equal(input.fs, fs);
  assert.equal(input.clock, Date);
  assert.equal(input.durableJsonFor, desktopJsonFile);
  assert.match(fn(input, "id")() as string, /^[0-9a-f-]{36}$/);
  assert.equal(storage.desktopRetirement, retirement);
  assert.equal(storage.desktopPartitions, interlock);
});

test("the interlock reads this profile's paths and tracked list, and the site catalog lazily", () => {
  const input = bound();
  assert.equal(fn(input.app as Ports, "getPath")("sessionData"), "/profile/sessionData");
  assert.equal(input.session, session);
  assert.deepEqual(input.fs, { partitionFs: fs });
  assert.equal((input.fileLock as Ports).withFileLock, withFileLock);
  assert.equal(input.projectsPath, sitesFilePath({ userDataDir: "/profile/userData" }));
  siteDirs = ["/sites/bakery", "/sites/florist"];
  assert.deepEqual(fn(input.catalog as Ports, "listSiteDirs")(), ["/sites/bakery", "/sites/florist"]);
});

test("this process is identified by pid, boot and host; liveness treats only ESRCH as gone", () => {
  const proc = bound().process as Ports & { pid: number; bootId: string; hostname: string };
  assert.equal(proc.pid, process.pid);
  assert.equal(typeof proc.bootId, "string");
  assert.ok(proc.bootId.length > 0);
  assert.equal(typeof proc.hostname, "string");
  assert.equal(fn(proc, "isAlive")({ pid: process.pid }), true);
  assert.equal(fn(proc, "isAlive")({ pid: 2 ** 22 + 12345 }), false, "no such process");
  assert.match(fn(proc, "newToken")() as string, /^[0-9a-f]{32}$/);
});

test("other instances are found through this profile's presence directory", () => {
  const [source] = bound().instances as unknown[];
  assert.deepEqual(source, { claims: true });
  const presence = captured.presence ?? assert.fail("no presence source");
  assert.equal(presence.directory, presenceDirPath({ userDataDir: "/profile/userData" }));
  const presenceFs = presence.fs as Ports;
  const here = new URL(".", import.meta.url).pathname;
  assert.ok((fn(presenceFs, "readdirSync")({ path: here }) as string[]).includes("profile-storage.test.ts"));
  assert.match(fn(presenceFs, "readFileSync")({ path: new URL(import.meta.url).pathname, encoding: "utf8" }) as string, /profile-storage/);
  assert.equal(fn(presence, "liveness")({ pid: process.pid }), true);
});

test("an invalidated partition's ledger record is named by its folder, without the persist: scheme", async () => {
  const ports = bound().retirement as Ports;
  await fn(ports, "invalidate")({ partition: "persist:site-a", reason: "acquired" });
  fn(ports, "invalidateSync")({ partition: "persist:site-b", reason: "tracked" });
  fn(ports, "invalidateSync")({ partition: "site-c", reason: "tracked" });
  assert.deepEqual(invalidated, [
    [{ partition: "site-a", reason: "acquired" }, {}], [{ partition: "site-b", reason: "tracked" }, {}], [{ partition: "site-c", reason: "tracked" }, {}],
  ]);
});

test("opening a partition runs the cache maintenance hooks, and interlock events are logged in one line", async (t) => {
  const request = { partition: "persist:site-a", subjectDir: "/sites/bakery", session };
  await fn(bound(), "openMaintenance")(request);
  assert.deepEqual(opened, [request]);
  const warn = t.mock.method(console, "warn", () => {});
  fn(bound(), "log")({ event: "acquired", partition: "persist:site-a", detail: "fresh" });
  fn(bound(), "log")({ event: "registered" });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[partitions] acquired persist:site-a: fresh"], ["[partitions] registered"]]);
});

test("the interlock's clock, sleep and repeating timer are real and unref'd", async () => {
  const clock = bound().clock as Ports;
  assert.equal(typeof fn(clock, "mono")(), "number");
  assert.ok(Math.abs((fn(clock, "now")() as number) - Date.now()) < 1000);
  const scheduler = bound().scheduler as Ports;
  await fn(scheduler, "sleep")({ ms: 1 });
  let runs = 0;
  const timer = fn(scheduler, "every")({ ms: 1, run: () => { runs += 1; } }) as { cancel: () => void };
  await new Promise((resolve) => setTimeout(resolve, 20));
  timer.cancel();
  const stopped = runs;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(stopped > 0);
  assert.equal(runs, stopped, "a cancelled timer stops");
});

test("cache maintenance uses the packaged evidence for this exact Electron and this profile's marker and versions", async () => {
  const evidence = cachePolicy.evidenceForElectron({ records: cachePolicy.PACKAGED_CACHE_EVIDENCE, electronVersion: process.versions.electron, platform: process.platform });
  assert.deepEqual(storage.cacheEvidence, evidence);
  const cache = captured.cache ?? assert.fail("no cache policy");
  const codeCache = captured.codeCache ?? assert.fail("no code cache");
  assert.deepEqual(fn(cache, "evidenceForBundledElectron")(), evidence);
  assert.equal(cache.app, electron.app);
  assert.equal(codeCache.appVersion, "0.1.46");
  assert.equal(codeCache.argv, process.argv);
  assert.equal(codeCache.sessionDataDir, "/profile/sessionData");
  assert.equal(codeCache.marker, cache.marker);
  assert.equal(codeCache.interlock, cache.interlock);
  const shared = cache.interlock as Ports;
  assert.equal(shared.readHoldersStrict, interlock.readHoldersStrict);
  assert.equal(shared.newToken, interlock.newToken);
  assert.equal(shared.isManaged, interlock.isManaged);
  await fn(shared.clock as Ports, "sleep")({ ms: 1 });
  assert.deepEqual(captured.maintenance, { cache: { cache: true }, codeCache: { codeCache: true } });
  assert.equal(await storage.cacheMeasure({ path: "/sites/bakery" }), 2048);
  assert.equal(cache.measure, storage.cacheMeasure);
});

test("a failed holder registration is logged, and the profile still binds", (t) => {
  const error = t.mock.method(console, "error", () => {});
  registration = { state: "failed", reason: "presence dir unwritable" };
  bindProfileStorage({ listSiteDirs: () => [] });
  registration = { state: "registered" };
  bindProfileStorage({ listSiteDirs: () => [] });
  assert.deepEqual(error.mock.calls.map((call) => call.arguments).filter((args) => String(args[0]).startsWith("[partitions]")),
    [["[partitions] holder registration failed: presence dir unwritable"]]);
});

test("the boot partition pass runs once over the interlock, ledger and boot cache hook, and its report is kept", async (t) => {
  assert.equal(storage.lastPartitionPass(), null);
  await storage.runPartitionPassOnBoot();
  assert.deepEqual(storage.lastPartitionPass(), { report: "pass-1" });
  const pass = captured.pass ?? assert.fail("the boot pass did not run");
  assert.equal(pass.partitionPass, partitions.runPartitionPass);
  assert.equal(pass.claims, interlock);
  assert.equal(pass.ledger, retirement.ledger);
  assert.equal((pass.root as Ports).isManaged, interlock.isManaged);
  assert.deepEqual(pass.maintenance, [bootHook]);
  assert.match(fn(pass, "newToken")() as string, /^[0-9a-f]{32}$/);
  assert.equal(typeof fn(pass, "mono")(), "number");
  await fn(pass.scheduler as Ports, "sleep")({ ms: 1 });
  const warn = t.mock.method(console, "warn", () => {});
  fn(pass, "log")({ event: "swept", detail: "2 asides" });
  fn(pass, "log")({ event: "clean" });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[partitions] swept: 2 asides"], ["[partitions] clean"]]);
});
