/** `importSiteArchive`: the child process is faked, so each exit shape is proven without booting a CLI. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { importSiteArchive, stopRunningImports, tidyInterruptedImports } from "./site-archive-import.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** A fake child: the test pushes output and exits it. `exit` also closes stdio, as a real child does. */
function fakeChild() {
  const emitter = new EventEmitter();
  const child = {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: [] as string[],
    once: (event: string, listener: (...args: never[]) => void) => { emitter.once(event, listener as never); return child; },
    kill: (signal?: string) => { child.killed.push(String(signal)); },
    exitOnly: (code: number | null, signal: string | null = null) => emitter.emit("exit", code, signal),
    close: (code: number | null, signal: string | null = null) => emitter.emit("close", code, signal),
    exit: (code: number | null, signal: string | null = null) => { child.exitOnly(code, signal); child.close(code, signal); },
    fail: (error: Error) => emitter.emit("error", error),
  };
  const stdinText: string[] = [];
  child.stdin.on("data", (chunk) => stdinText.push(String(chunk)));
  return { child, stdinText };
}

const RESULT = JSON.stringify({ dir: "/d", name: "d", siteId: "i" });

/** `importSiteArchive` resolves `null` only when the person cancels; these tests expect a site, so a
 *  `null` here is itself a failure rather than something the caller has to guard against. */
async function importedSite(promise: ReturnType<typeof importSiteArchive>) {
  const site = await promise;
  assert.ok(site, "expected an imported site, got a cancelled import");
  return site;
}
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function run(source: Parameters<typeof importSiteArchive>[0]["source"], optional: { timeoutMs?: number; graceMs?: number; closeWaitMs?: number } = {}) {
  const fake = fakeChild();
  const spawned: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const promise = importSiteArchive({ source, repoRoot: REPO_ROOT, cliMode: "source" }, {
    spawnFn: (command, args, options) => { spawned.push({ command, args, env: options.env }); return fake.child as never; },
    baseEnv: { PATH: "/usr/bin", TOVU_ADMIN_PASSWORD: "deployment-secret", TOVU_ADMIN_USER: "root" },
    ...optional,
  });
  return { ...fake, promise, spawned };
}

test("resolves the child's last output line, ignoring earlier chatter", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  child.stdout.write("a library logged this first\n");
  child.stdout.write(`${JSON.stringify({ dir: "/s/site", name: "site", siteId: "id-1", warnings: ["kept off"] })}\n`);
  child.exit(0);
  assert.deepEqual(await promise, { dir: "/s/site", name: "site", siteId: "id-1", warnings: ["kept off"] });
});

test("sends the source on stdin, never argv, and gives the child no deployment credential", async () => {
  const { child, promise, spawned, stdinText } = run({ url: "https://example.com/x.tovu.zip?token=SECRET" });
  child.stdout.write(`${JSON.stringify({ dir: "/d", name: "d", siteId: "i" })}\n`);
  child.exit(0);
  assert.deepEqual((await importedSite(promise)).warnings, []);
  assert.deepEqual(JSON.parse(stdinText.join("")), { choice: "new", url: "https://example.com/x.tovu.zip?token=SECRET" });
  assert.equal(stdinText.join("").endsWith("\n"), true, "one line, so the child can read it without waiting for the end of stdin");
  assert.equal(spawned[0]!.args.join(" ").includes("SECRET"), false);
  assert.equal(spawned[0]!.args.at(-1), "import-local");
  assert.equal("TOVU_ADMIN_PASSWORD" in spawned[0]!.env, false);
  assert.equal("TOVU_ADMIN_USER" in spawned[0]!.env, false);
});

test("a VALIDATION refusal reaches the person in the importer's own words", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.stderr.write("tovu: VALIDATION: ZIP size or SHA-256 mismatch.\n");
  child.exit(1);
  await assert.rejects(promise, { message: "ZIP size or SHA-256 mismatch." });
});

test("any other failure says no website was made and keeps the details for copying", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.stderr.write("tovu: INTERNAL: disk full\n");
  child.exit(1);
  await assert.rejects(promise, { message: "The import stopped before it finished. No website was created. Details: INTERNAL: disk full" });
});

test("a child that dies with no error line reports its exit code and stderr tail", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.stderr.write("segfault-ish noise");
  child.exit(139);
  await assert.rejects(promise, { message: /exit code 139: segfault-ish noise/ });
});

test("a child killed by a signal says which signal, not a missing exit code", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.stderr.write("heap out of memory");
  child.exit(null, "SIGKILL");
  await assert.rejects(promise, { message: /Details: stopped by signal SIGKILL: heap out of memory/ });
});

test("a result that is not the expected shape is refused with a way forward", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.stdout.write("{\"unexpected\":true}\n");
  child.exit(0);
  await assert.rejects(promise, { message: /did not report where the new website is\. Use Rescan/ });
});

test("a child that runs past the deadline is asked to stop, then killed, and the person is told", async () => {
  const { child, promise } = run({ file: "/a.zip" }, { timeoutMs: 5, graceMs: 15 });
  await tick(10);
  assert.equal(child.stdin.writableEnded, true, "closing stdin is the stop request");
  assert.deepEqual(child.killed, []);
  await tick(40);
  assert.deepEqual(child.killed, ["SIGKILL"], "a child stuck on a read that never returns must not hold the page forever");
  child.exit(null);
  await assert.rejects(promise, { message: /took too long and was stopped\. No website was created/ });
});

test("a child that cannot start rejects with the spawn error", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.fail(new Error("spawn ENOENT"));
  await assert.rejects(promise, { message: "spawn ENOENT" });
});

test("stdin stays open while the import runs, because its closing is what stops the child", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  await tick(5);
  assert.equal(child.stdin.writableEnded, false);
  child.stdout.write(`${RESULT}\n`);
  child.exit(0);
  await promise;
});

test("quitting closes stdin, sends no signal, waits for the exit, and the import fails in plain words", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  const settled = promise.then(() => "resolved", (error: Error) => error.message);
  const stopped = stopRunningImports();
  assert.equal(child.stdin.writableEnded, true);
  assert.deepEqual(child.killed, [], "SIGTERM cannot run the child's cleanup on Windows");
  let done = false;
  void stopped.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false, "must wait for the child to finish removing its partial site");
  child.exit(1);
  await stopped;
  assert.match(String(await settled), /Tovu was closing\. No website was created/);
});

test("stopping when nothing is importing resolves at once, and a finished import is no longer tracked", async () => {
  await stopRunningImports();
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  child.stdout.write(`${RESULT}\n`);
  child.exit(0);
  await promise;
  await stopRunningImports();
  assert.deepEqual(child.killed, []);
  assert.equal(child.stdin.writableEnded, false, "a finished import is not stopped");
});

test("a child that ignores the stop is killed after the grace period", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  void promise.catch(() => undefined);
  const stopped = stopRunningImports({}, { graceMs: 5 });
  await tick();
  assert.deepEqual(child.killed, ["SIGKILL"]);
  child.exit(null);
  await stopped;
});

test("a child that exits in time is not killed afterwards", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  void promise.catch(() => undefined);
  const stopped = stopRunningImports({}, { graceMs: 5 });
  child.exit(1);
  await stopped;
  await tick();
  assert.deepEqual(child.killed, []);
});

test("an import that finished as the stop arrived still returns its site: it exists on disk", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  const stopped = stopRunningImports();
  child.stdout.write(`${RESULT}\n`);
  child.exit(0);
  await stopped;
  assert.equal((await importedSite(promise)).siteId, "i");
});

test("Cancel resolves with no site, and a second stop reason does not change that", async () => {
  const { child, promise } = run({ file: "/a/b.tovu.zip" });
  const stopped = stopRunningImports({}, { reason: "cancel" });
  void stopRunningImports();
  child.exit(1);
  await stopped;
  assert.equal(await promise, null);
});

test("output that arrives between exit and close is still read", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.exitOnly(0);
  child.stdout.write(`${RESULT}\n`);
  await tick(5);
  child.close(0);
  assert.equal((await importedSite(promise)).siteId, "i");
});

test("a refusal that arrives between exit and close is not lost", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  child.exitOnly(1);
  child.stderr.write("tovu: VALIDATION: ZIP size or SHA-256 mismatch.\n");
  await tick(5);
  child.close(1);
  await assert.rejects(promise, { message: "ZIP size or SHA-256 mismatch." });
});

test("a grandchild that holds stdout open cannot keep the import pending after the child exits", async () => {
  const { child, promise } = run({ file: "/a.zip" }, { closeWaitMs: 5 });
  child.stdout.write(`${RESULT}\n`);
  await tick(1);
  child.exitOnly(0);
  assert.equal((await importedSite(promise)).siteId, "i");
});

for (const [name, files, spawns] of [
  ["a clean launch starts no child", ["readme.txt"], 0],
  ["saved history alone starts no child", ["0.json"], 0],
  ["a missing folder starts no child", null, 0],
  ["a leftover stage starts one tidy request", ["0.stage"], 1],
  ["a leftover upload starts one tidy request", ["0.upload.zip", "1.upload.zip"], 1],
] as const) test(`startup tidy: ${name}`, async t => {
  const fake = fakeChild();
  const spawned: string[][] = [];
  const done = tidyInterruptedImports({ appData: "/profile", repoRoot: REPO_ROOT, cliMode: "source" }, {
    readDir: (dir: string) => { if (dir === tmpdir()) return []; assert.equal(dir, path.join("/profile", "site-imports", "local")); if (files === null) throw new Error("ENOENT"); return [...files]; },
    spawnFn: (_command, args) => { spawned.push(args); return fake.child as never; },
    baseEnv: { PATH: "/usr/bin" },
  });
  t.after(async () => { fake.child.exit(0); await done; });
  await tick(1);
  assert.equal(spawned.length, spawns);
  if (spawns) {
    assert.deepEqual(JSON.parse(fake.stdinText.join("")), { tidy: true });
    fake.child.exit(0);
  }
  await done;
  assert.equal(spawned.length, spawns);
});

test("startup tidy never fails the launch: a child that fails is only ignored", async () => {
  const fake = fakeChild();
  const done = tidyInterruptedImports({ appData: "/profile", repoRoot: REPO_ROOT, cliMode: "source" }, { readDir: () => ["0.stage"], spawnFn: () => fake.child as never, baseEnv: { PATH: "/usr/bin" } });
  await tick(1);
  fake.child.exit(1);
  await done;
});


for (const missing of [false, true]) test(`startup tidy checks database temp folders when the registry is ${missing ? "missing" : "clean"}`, async () => {
  const fake = fakeChild();
  const reads: string[] = [];
  let spawns = 0;
  const done = tidyInterruptedImports({ appData: "/profile", repoRoot: REPO_ROOT, cliMode: "source" }, {
    readDir: dir => {
      reads.push(dir);
      if (dir === tmpdir()) return ["tovu-import-db-example"];
      if (missing) throw new Error("ENOENT");
      return ["readme.txt"];
    },
    spawnFn: () => { spawns++; return fake.child as never; },
    baseEnv: { PATH: "/usr/bin" },
  });
  await tick(1);
  try {
    assert.equal(spawns, 1);
    assert.deepEqual(reads, [path.join("/profile", "site-imports", "local"), tmpdir()]);
    assert.deepEqual(JSON.parse(fake.stdinText.join("")), { tidy: true });
  } finally { fake.child.exit(0); await done; }
});

test("a child with no stdin that exits without a valid result still reports the Rescan recovery", async () => {
  const { child } = fakeChild();
  const promise = importSiteArchive({ source: { file: "/a.zip" }, repoRoot: REPO_ROOT, cliMode: "source" }, {
    spawnFn: () => ({ ...child, stdin: null }),
    baseEnv: { PATH: "/usr/bin" },
  });
  child.stdout.write("not a JSON result\n");
  child.exit(0);
  await assert.rejects(promise, { message: "The import finished but did not report where the new website is. Use Rescan to find it." });
});

test("startup tidy finds a staged import on disk and sends a cleanup-only request", async (t) => {
  const appData = fs.mkdtempSync(path.join(tmpdir(), "desktop-interrupted-import-"));
  t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
  const staging = path.join(appData, "site-imports", "local");
  fs.mkdirSync(staging, { recursive: true });
  fs.writeFileSync(path.join(staging, "interrupted.stage"), "");
  const fake = fakeChild();
  const commands: string[] = [];
  const done = tidyInterruptedImports({ appData, repoRoot: REPO_ROOT, cliMode: "source" }, {
    baseEnv: { PATH: "/usr/bin" },
    spawnFn: (_command, args) => { commands.push(args.at(-1)!); return fake.child; },
  });
  try {
    assert.deepEqual(commands, ["import-local"]);
    assert.deepEqual(fake.stdinText, ['{"tidy":true}\n']);
  } finally { fake.child.exit(0); await done; }
});

for (const suffix of ["stage", "upload.zip", "upload.json", null] as const) {
  test(`startup tidy checks the payload namespace (${suffix ?? "history and marker only"}) without changing history`, async t => {
    const appData = fs.mkdtempSync(path.join(tmpdir(), "desktop-import-payloads-"));
    t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
    const registry = path.join(appData, "site-imports", "local");
    const payloads = path.join(registry, "payloads");
    fs.mkdirSync(payloads, { recursive: true });
    const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const history = path.join(registry, `${id}.json`);
    const savedHistory = JSON.stringify({ importId: id, status: "ready" });
    fs.writeFileSync(history, savedHistory);
    fs.writeFileSync(path.join(registry, "import-index.state.json"), "{}");
    fs.writeFileSync(path.join(registry, "site-imports.db"), "index fixture");
    fs.writeFileSync(path.join(payloads, ".namespace-v1"), "");
    if (suffix === "stage") fs.mkdirSync(path.join(payloads, `${id}.${suffix}`));
    else if (suffix !== null) fs.writeFileSync(path.join(payloads, `${id}.${suffix}`), "payload fixture");
    const fake = fakeChild();
    const commands: string[] = [];
    const done = tidyInterruptedImports({ appData, repoRoot: REPO_ROOT, cliMode: "source" }, {
      readDir: dir => dir === tmpdir() ? [] : fs.readdirSync(dir),
      baseEnv: { PATH: "/usr/bin" },
      spawnFn: (_command, args) => { commands.push(args.at(-1)!); return fake.child; },
    });
    try {
      assert.deepEqual(commands, suffix === null ? [] : ["import-local"]);
      assert.deepEqual(fake.stdinText, suffix === null ? [] : ['{"tidy":true}\n']);
      assert.equal(fs.readFileSync(history, "utf8"), savedHistory);
    } finally { fake.child.exit(0); await done; }
  });
}

test("quit still drains its wait when an import child reports an error rather than an exit", async () => {
  const { child, promise } = run({ file: "/a.zip" });
  const failed = assert.rejects(promise, { message: "child lost its process handle" });
  const stopped = stopRunningImports({}, { reason: "quit" });
  assert.equal(child.stdin.writableEnded, true);
  child.fail(new Error("child lost its process handle"));
  await stopped;
  await failed;
  assert.deepEqual(child.killed, []);
});

test("a child that closes stdin early does not fail the import; its exit code and output still decide", async () => {
  const { child, promise } = run({ file: "/a/early.tovu.zip" });
  child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  child.stdout.write(`${RESULT}\n`);
  child.exit(0);
  assert.deepEqual(await importedSite(promise), { dir: "/d", name: "d", siteId: "i", warnings: [] });
});

test("only the last 64 KiB of child output is kept, so an error line scrolled far out cannot be reported", async () => {
  const { child, promise } = run({ file: "/a/noisy.tovu.zip" });
  child.stderr.write("tovu: VALIDATION: an early stale line\n");
  child.stderr.write("progress\n".repeat(8 * 1024)); // 72 KiB of chatter after it.
  child.stderr.write("final words\n");
  child.exit(1);
  await assert.rejects(promise, (error: Error) => {
    assert.equal(error.message.startsWith("The import stopped before it finished. No website was created. Details: exit code 1: "), true, error.message);
    assert.equal(error.message.includes("stale"), false);
    assert.equal(error.message.endsWith("progress\nfinal words"), true);
    return true;
  });
});

test("startup tidy logs why leftovers could not be removed", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  await tidyInterruptedImports({ appData: "/profile", repoRoot: REPO_ROOT, cliMode: "source" }, {
    readDir: () => ["0.upload.zip"], baseEnv: { PATH: "/usr/bin" },
    spawnFn: () => { throw Object.assign(new Error("spawn failed"), { code: "ENOENT" }); },
  });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ["[site-import] leftovers from an interrupted import were not removed: Error(ENOENT)"],
  ]);
});

test("startup tidy never fails the launch when the importer cannot even be started", async () => {
  let spawns = 0;
  await tidyInterruptedImports({ appData: "/profile", repoRoot: REPO_ROOT, cliMode: "source" }, {
    readDir: () => ["0.upload.zip"], baseEnv: { PATH: "/usr/bin" },
    spawnFn: () => { spawns += 1; throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }); },
  });
  assert.equal(spawns, 1);
});

test("file imports explicitly create a new site even when a match exists", async () => {
  const { child, promise, stdinText } = run({ file: "copy.zip" });
  child.stdout.write(RESULT);
  child.exit(0);
  assert.equal((await importedSite(promise)).siteId, "i");
  assert.deepEqual(JSON.parse(stdinText.join("")), { file: "copy.zip", choice: "new" });
});

test("a pending choice retains its matches and never suggests rescanning", async () => {
  const choice = { status: "choose", importId: "pending", choices: ["update", "new"], matches: [{ siteId: "i", name: "Site" }] };
  const { child, promise } = run({ file: "copy.zip" });
  child.stdout.write(JSON.stringify(choice));
  child.exit(0);
  await assert.rejects(promise, /choose.*No website was created/i);
  const parser = await import("./site-archive-import.ts");
  assert.deepEqual(parser.parseResult({ stdout: JSON.stringify(choice) }), choice);
});
