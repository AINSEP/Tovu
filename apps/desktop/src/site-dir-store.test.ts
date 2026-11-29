/**
 * @file Direct tests for `site-dir-store.ts`.
 *
 * The `tovu init` path is exercised against a real CLI in one test and a fake `spawnFn` everywhere
 * else, so the decision logic in `resolveSiteDir` is asserted without paying for a site creation per
 * case. Nothing here touches the repo's own `sites/`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter, once } from "node:events";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Writable } from "node:stream";
import { validatePasswordPolicy } from "@jini-ai/user-management/server";

import { SiteDirSelectionCancelled, stateFilePath, rememberSiteDir, existingRecentSiteDirs, classifySiteDir, classifySiteDirSafely, resolveDevFallback, initSiteDir, resolveOrInitSiteDir, adoptSiteDir, resolveSiteDir } from "./site-dir-store.ts";
import type { RejectedDevFallback } from "./site-dir-store.ts";
import { createSitesWorkspace } from "./shared-sites.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tovu-desktop-sitedir-"));
}

/** A directory that looks like a booted Tovu site to `classifySiteDir` — both marker files present. */
function fakeSiteDir(): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "fixture" }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: "fixture", schemaVersion: 1 }));
  return dir;
}

function tempStatePath(): string {
  return stateFilePath({ userDataDir: tempDir() });
}

/** A `tovu init` child that exits with `code`, having written `output` to stderr. */
interface FakeInitChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
}

function fakeInitChild(code: number, output = ""): FakeInitChild {
  const child = new EventEmitter() as FakeInitChild;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  queueMicrotask(() => {
    if (output) child.stderr.write(output);
    child.emit("exit", code, null);
  });
  return child;
}

/** A repo root just complete enough for `resolveCliEntry` to succeed. */
function fakeRepoRoot(): string {
  const root = tempDir();
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ bin: { tovu: "dist/src/cli/main.js" } }));
  fs.mkdirSync(path.join(root, "dist", "src", "cli"), { recursive: true });
  fs.writeFileSync(path.join(root, "dist", "src", "cli", "main.js"), "");
  return root;
}

test("desktop init gives each new site a unique stdin-only owner password", async () => {
  const passwords: string[] = [];
  for (const adminPassword of [undefined, undefined, " desktop chosen 🔑 "]) {
    let payload = "";
    let argv: string[] = [];
    let env: NodeJS.ProcessEnv = {};
    await initSiteDir({
      repoRoot: fakeRepoRoot(), dir: "/new/site", adminPassword,
      baseEnv: { TOVU_ADMIN_PASSWORD: "inherited-private-password", TOVU_ADMIN_USER: "inherited-owner" },
      agentPluginTokens: { supabase: "synthetic-plugin-token" },
      spawnFn: (_command, args, options) => {
        argv = args;
        env = options.env!;
        assert.deepEqual(options.stdio, ["pipe", "pipe", "pipe"]);
        const child = fakeInitChild(0);
        child.stdin.on("data", (chunk) => { payload += String(chunk); });
        return child;
      },
    });
    assert.deepEqual(argv.slice(1), ["init", "/new/site", "--create-input-stdin"]);
    const submitted = JSON.parse(payload);
    assert.equal(typeof submitted.adminPassword, "string");
    assert.ok(submitted.adminPassword.length > 0);
    assert.equal(validatePasswordPolicy({ password: submitted.adminPassword }), null);
    assert.deepEqual(submitted.agentPluginTokens, { supabase: "synthetic-plugin-token" });
    assert.ok(!argv.join(" ").includes(submitted.adminPassword));
    assert.ok(!JSON.stringify(env).includes(submitted.adminPassword));
    assert.equal(env.TOVU_ADMIN_PASSWORD, undefined);
    assert.equal(env.TOVU_ADMIN_USER, undefined);
    if (adminPassword === undefined) passwords.push(submitted.adminPassword);
    else assert.equal(submitted.adminPassword, adminPassword);
  }
  assert.notEqual(passwords[0], passwords[1]);
  assert.ok(!passwords.includes("tovu-dev"));
});

test("classifySiteDir calls a folder with a config.json a site", () => {
  assert.equal(classifySiteDir({ dir: fakeSiteDir() }), "site");
});

test("classifySiteDir calls an absent or empty folder empty", () => {
  assert.equal(classifySiteDir({ dir: path.join(tempDir(), "does-not-exist") }), "empty");
  assert.equal(classifySiteDir({ dir: tempDir() }), "empty");
});

test("classifySiteDir calls a folder of unrelated files occupied", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "taxes.pdf"), "");
  assert.equal(classifySiteDir({ dir }), "occupied");
});

test("classifySiteDir calls a folder with only config.json incomplete, not a site", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "fixture" }));
  // Real, populated data (like `sites/tovu-com`) — non-empty, but still missing `.site-meta.json`.
  fs.writeFileSync(path.join(dir, "content.db"), "");
  assert.equal(classifySiteDir({ dir }), "incomplete");
});

test("classifySiteDir calls a folder with only .site-meta.json incomplete too", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: "fixture" }));
  assert.equal(classifySiteDir({ dir }), "incomplete");
});

test("resolveDevFallback reports nothing to try when there is no devFallbackDir at all", () => {
  assert.deepEqual(resolveDevFallback({ devFallbackDir: undefined }), { useDir: null, rejected: null });
});

test("resolveDevFallback returns useDir directly for a real site, with no rejected reason", () => {
  const dir = fakeSiteDir();
  assert.deepEqual(resolveDevFallback({ devFallbackDir: dir }), { useDir: dir, rejected: null });
});

test("resolveDevFallback rejects a non-site folder and names which marker file(s) are missing", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "half" }));
  assert.deepEqual(resolveDevFallback({ devFallbackDir: dir }), { useDir: null, rejected: { dir, kind: "incomplete", missing: [".site-meta.json"] } });
});

test("existingRecentSiteDirs drops folders that were moved or deleted since they were remembered", () => {
  const statePath = tempStatePath();
  const alive = fakeSiteDir();
  rememberSiteDir({ statePath, dir: "/gone/for/good" });
  rememberSiteDir({ statePath, dir: alive });
  assert.deepEqual(existingRecentSiteDirs({ statePath }), [alive]);
});

test("resolveSiteDir lets TOVU_DESKTOP_SITE_DIR win over everything, without asking", async () => {
  let asked = false;
  const override = fakeSiteDir();
  const dir = await resolveSiteDir({
    envDir: override,
    onMissingSite: "fail",
    statePath: tempStatePath(),
    devFallbackDir: fakeSiteDir(),
    repoRoot: fakeRepoRoot(),
    pickDir: () => {
      asked = true;
      return null;
    },
  });
  assert.equal(dir, override);
  assert.equal(asked, false);
});

test('resolveSiteDir fails fast, with a specific reason, when TOVU_DESKTOP_SITE_DIR names an empty folder under the "fail" policy', async () => {
  const empty = tempDir();
  await assert.rejects(
    resolveSiteDir({
      envDir: empty,
      onMissingSite: "fail",
      statePath: tempStatePath(),
      repoRoot: fakeRepoRoot(),
      pickDir: () => assert.fail("an env override must never fall through to the picker"),
    }),
    /has no Tovu site in it yet/,
  );
  // Refusing to init means refusing to init — no marker files appear.
  assert.equal(fs.existsSync(path.join(empty, "config.json")), false);
});

test('resolveSiteDir DOES initialize an empty TOVU_DESKTOP_SITE_DIR under the "init" policy — the policy is what decides, not the branch', async () => {
  const empty = tempDir();
  let args: string[] | undefined;
  const dir = await resolveSiteDir({
    envDir: empty,
    onMissingSite: "init",
    statePath: tempStatePath(),
    repoRoot: fakeRepoRoot(),
    spawnFn: (_command, spawnArgs) => {
      args = spawnArgs;
      return fakeInitChild(0);
    },
    pickDir: () => assert.fail("an env override must never fall through to the picker"),
  });
  assert.equal(dir, empty);
  assert.deepEqual(args!.slice(1), ["init", empty, "--create-input-stdin"]);
});

test("resolveSiteDir still refuses an occupied or half-initialized TOVU_DESKTOP_SITE_DIR under either policy", async () => {
  const occupied = tempDir();
  fs.writeFileSync(path.join(occupied, "taxes.pdf"), "");
  for (const onMissingSite of ["init", "fail"] as const) {
    await assert.rejects(
      resolveSiteDir({ envDir: occupied, onMissingSite, statePath: tempStatePath(), repoRoot: fakeRepoRoot() }),
      /is not a Tovu site and is not empty/,
    );
  }
});

test("resolveSiteDir requires an explicit onMissingSite when envDir is set — no silent default", async () => {
  await assert.rejects(
    resolveSiteDir({ envDir: fakeSiteDir(), statePath: tempStatePath(), repoRoot: fakeRepoRoot() }),
    /onMissingSite must be "init" or "fail"/,
  );
});

test("resolveSiteDir reuses the most recent remembered site, so the user is asked exactly once", async () => {
  const statePath = tempStatePath();
  const first = fakeSiteDir();
  const second = fakeSiteDir();
  rememberSiteDir({ statePath, dir: first });
  rememberSiteDir({ statePath, dir: second });

  const dir = await resolveSiteDir({
    statePath,
    repoRoot: fakeRepoRoot(),
    pickDir: () => assert.fail("should not have prompted"),
  });
  assert.equal(dir, second);
});

test("resolveSiteDir falls back to the repo's own sites/ dir in a checkout", async () => {
  const fallback = fakeSiteDir();
  const dir = await resolveSiteDir({
    statePath: tempStatePath(),
    devFallbackDir: fallback,
    repoRoot: fakeRepoRoot(),
    pickDir: () => assert.fail("should not have prompted"),
  });
  assert.equal(dir, fallback);
});

test("resolveSiteDir ignores a dev fallback that is not actually a site — the packaged case", async () => {
  const picked = fakeSiteDir();
  const dir = await resolveSiteDir({
    statePath: tempStatePath(),
    devFallbackDir: path.join(tempDir(), "no-such-sites-dir"),
    repoRoot: fakeRepoRoot(),
    pickDir: () => picked,
  });
  assert.equal(dir, picked);
});

test("resolveSiteDir tells pickDir which dev fallback it rejected and why — absent dir", async () => {
  const fallback = path.join(tempDir(), "no-such-sites-dir");
  let received: RejectedDevFallback | null | undefined;
  await assert.rejects(
    resolveSiteDir({
      statePath: tempStatePath(),
      devFallbackDir: fallback,
      repoRoot: fakeRepoRoot(),
      pickDir: ({ rejectedDefault }) => {
        received = rejectedDefault;
        return null;
      },
    }),
    SiteDirSelectionCancelled,
  );
  assert.deepEqual(received, { dir: fallback, kind: "empty" });
});

test("resolveSiteDir tells pickDir which dev fallback it rejected and why — real folder, no marker files at all (sites/tovu-com's actual shape)", async () => {
  const fallback = tempDir();
  fs.writeFileSync(path.join(fallback, "content.db"), "");
  let received: RejectedDevFallback | null | undefined;
  await assert.rejects(
    resolveSiteDir({
      statePath: tempStatePath(),
      devFallbackDir: fallback,
      repoRoot: fakeRepoRoot(),
      pickDir: ({ rejectedDefault }) => {
        received = rejectedDefault;
        return null;
      },
    }),
    SiteDirSelectionCancelled,
  );
  assert.deepEqual(received, { dir: fallback, kind: "occupied", missing: ["config.json", ".site-meta.json"] });
});

test("resolveSiteDir tells pickDir which single marker file is missing — the half-initialized case", async () => {
  const fallback = tempDir();
  fs.writeFileSync(path.join(fallback, "config.json"), JSON.stringify({ name: "fixture" }));
  fs.writeFileSync(path.join(fallback, "content.db"), "");
  let received: RejectedDevFallback | null | undefined;
  await assert.rejects(
    resolveSiteDir({
      statePath: tempStatePath(),
      devFallbackDir: fallback,
      repoRoot: fakeRepoRoot(),
      pickDir: ({ rejectedDefault }) => {
        received = rejectedDefault;
        return null;
      },
    }),
    SiteDirSelectionCancelled,
  );
  assert.deepEqual(received, { dir: fallback, kind: "incomplete", missing: [".site-meta.json"] });
});

test("resolveSiteDir passes null to pickDir when there is nothing to reject (no devFallbackDir)", async () => {
  let received: RejectedDevFallback | null | string = "not called";
  await assert.rejects(
    resolveSiteDir({
      statePath: tempStatePath(),
      repoRoot: fakeRepoRoot(),
      pickDir: ({ rejectedDefault }) => {
        received = rejectedDefault;
        return null;
      },
    }),
    SiteDirSelectionCancelled,
  );
  assert.equal(received, null);
});

test("resolveSiteDir fails with a specific reason when nothing is remembered and there is no folder picker", async () => {
  const statePath = tempStatePath();
  await assert.rejects(
    resolveSiteDir({ statePath, repoRoot: fakeRepoRoot() }),
    { message: "site directory selection has no folder picker" },
  );
  assert.equal(fs.existsSync(statePath), false);
});

test("resolveSiteDir remembers what the user picked, so the next launch does not ask", async () => {
  const statePath = tempStatePath();
  const picked = fakeSiteDir();
  await resolveSiteDir({ statePath, repoRoot: fakeRepoRoot(), pickDir: () => picked });
  assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { recentSiteDirs: [picked] });
});

test("resolveSiteDir reports a cancelled picker (null or no value) as a cancellation, not a failure, and remembers nothing", async () => {
  for (const cancelled of [null, undefined]) {
    const statePath = tempStatePath();
    await assert.rejects(
      resolveSiteDir({ statePath, repoRoot: fakeRepoRoot(), pickDir: async () => cancelled }),
      SiteDirSelectionCancelled,
      String(cancelled),
    );
    assert.equal(fs.existsSync(statePath), false, String(cancelled));
  }
});

test('resolveOrInitSiteDir returns an already-valid site unchanged under either policy', async () => {
  const site = fakeSiteDir();
  for (const onMissingSite of ["init", "fail"] as const) {
    assert.equal(await resolveOrInitSiteDir({ dir: site, onMissingSite }), site);
  }
});

test('resolveOrInitSiteDir("init") runs `tovu init` for an empty folder, the same as adoptSiteDir', async () => {
  const empty = tempDir();
  let args: string[] | undefined;
  const dir = await resolveOrInitSiteDir({
    dir: empty,
    onMissingSite: "init",
    repoRoot: fakeRepoRoot(),
    name: "My Site",
    spawnFn: (_command, spawnArgs) => {
      args = spawnArgs;
      return fakeInitChild(0);
    },
  });
  assert.equal(dir, empty);
  assert.deepEqual(args!.slice(1), ["init", empty, "--name", "My Site", "--create-input-stdin"]);
});

test('resolveOrInitSiteDir("fail") refuses an empty folder with a specific reason instead of creating anything', async () => {
  const empty = tempDir();
  await assert.rejects(
    resolveOrInitSiteDir({ dir: empty, onMissingSite: "fail", spawnFn: () => assert.fail("must not run tovu init under the fail policy") }),
    /has no Tovu site in it yet/,
  );
});

test("resolveOrInitSiteDir refuses occupied and incomplete folders regardless of onMissingSite — neither is a policy decision", async () => {
  const occupied = tempDir();
  fs.writeFileSync(path.join(occupied, "taxes.pdf"), "");
  const incomplete = tempDir();
  fs.writeFileSync(path.join(incomplete, "config.json"), JSON.stringify({ name: "half" }));
  for (const onMissingSite of ["init", "fail"] as const) {
    await assert.rejects(resolveOrInitSiteDir({ dir: occupied, onMissingSite }), /is not a Tovu site and is not empty/);
    await assert.rejects(resolveOrInitSiteDir({ dir: incomplete, onMissingSite }), /is missing \.site-meta\.json/);
  }
});

test("adoptSiteDir refuses a folder of unrelated files instead of writing a database into it", async () => {
  const occupied = tempDir();
  fs.writeFileSync(path.join(occupied, "taxes.pdf"), "");
  await assert.rejects(
    adoptSiteDir({ dir: occupied, statePath: tempStatePath(), repoRoot: fakeRepoRoot() }),
    /is not a Tovu site and is not empty/,
  );
});

test("adoptSiteDir refuses a half-initialized folder instead of silently accepting it", async () => {
  const incomplete = tempDir();
  fs.writeFileSync(path.join(incomplete, "config.json"), JSON.stringify({ name: "fixture" }));
  fs.writeFileSync(path.join(incomplete, "content.db"), "");
  await assert.rejects(
    adoptSiteDir({ dir: incomplete, statePath: tempStatePath(), repoRoot: fakeRepoRoot() }),
    /is missing \.site-meta\.json — it looks like a half-initialized site/,
  );
});

test("adoptSiteDir runs `tovu init` for an empty folder", async () => {
  const empty = tempDir();
  let args: string[] | undefined;
  await adoptSiteDir({
    dir: empty,
    statePath: tempStatePath(),
    repoRoot: fakeRepoRoot(),
    name: "My Site",
    baseEnv: {},
    spawnFn: (_command, spawnArgs) => {
      args = spawnArgs;
      return fakeInitChild(0);
    },
  });
  assert.deepEqual(args!.slice(1), ["init", empty, "--name", "My Site", "--create-input-stdin"]);
});

test("adoptSiteDir does NOT re-init a folder that is already a site", async () => {
  const site = fakeSiteDir();
  await adoptSiteDir({
    dir: site,
    statePath: tempStatePath(),
    repoRoot: fakeRepoRoot(),
    spawnFn: () => assert.fail("should not have run `tovu init` over an existing site"),
  });
});

test("initSiteDir surfaces Tovu's own error code when init fails", async () => {
  await assert.rejects(
    initSiteDir({
      repoRoot: fakeRepoRoot(),
      dir: "/somewhere",
      baseEnv: {},
      spawnFn: () => fakeInitChild(3, "tovu: INIT_DIR_NOT_EMPTY: dir is not empty\n"),
    }),
    /tovu init failed for \/somewhere: INIT_DIR_NOT_EMPTY: dir is not empty/,
  );
});

test("initSiteDir reports the raw trimmed output when a failed init prints no `tovu: CODE:` line", async () => {
  await assert.rejects(
    initSiteDir({
      repoRoot: fakeRepoRoot(),
      dir: "/somewhere",
      baseEnv: {},
      spawnFn: () => fakeInitChild(1, "  Segmentation fault  \n"),
    }),
    { message: "tovu init failed for /somewhere: Segmentation fault" },
  );
});

test("initSiteDir hands the successful init's output to onInitOutput before resolving the dir", async () => {
  const seen: Array<{ output: string }> = [];
  const child = fakeInitChild(0);
  child.stdout.write("agent-plugin-tokens: none\n");
  const dir = await initSiteDir({
    repoRoot: fakeRepoRoot(),
    dir: "/a/new/site",
    baseEnv: {},
    spawnFn: () => child,
    onInitOutput: (event) => { seen.push(event); },
  });
  assert.equal(dir, "/a/new/site");
  assert.deepEqual(seen, [{ output: "agent-plugin-tokens: none\n" }]);
});

// 0.1.33: a spawn with stdin ignored made init fail with "expects a JSON object on stdin", which
// sent the release down the wrong path. Init always needs its create credentials, so say what broke.
test("initSiteDir refuses with a plain message when the spawned child has no stdin to send its credentials on", async () => {
  const child = Object.assign(fakeInitChild(0), { stdin: null });
  await assert.rejects(
    initSiteDir({ repoRoot: fakeRepoRoot(), dir: "/a/new/site", baseEnv: {}, spawnFn: () => child }),
    { message: "tovu init for /a/new/site could not receive its Agent Plugin tokens: its stdin is not a pipe" },
  );
});

test("initSiteDir names the missing stdin pipe, not init's own stdin complaint, when init exits non-zero without one", async () => {
  const child = Object.assign(fakeInitChild(1, "tovu: VALIDATION: init: --create-input-stdin expects a JSON object on stdin\n"), { stdin: null });
  await assert.rejects(
    initSiteDir({ repoRoot: fakeRepoRoot(), dir: "/a/new/site", adminPassword: "pw-1234567890", baseEnv: {}, spawnFn: () => child }),
    { message: "tovu init for /a/new/site could not receive its create credentials: its stdin is not a pipe" },
  );
});

// Regression: `tovu init`'s import chain reaches the SAME module-load-time `createApp()` `tovu
// serve` does (`program.ts` statically imports both `init.js` and `serve.js`), so a spawned `tovu
// init` with no `TOVU_SITE_DIR` crashes from a cwd with no `sites/tovu-com` exactly the way `serve`
// used to — confirmed live, 2026-09-05, by running the real CLI's `init` from such a cwd. This was
// fixed only for `serve`'s own env (`buildServeEnv`) and left `init` broken; "Open Site…"/"Open
// Recent" onto an empty folder calls this function, not `buildServeEnv`.
test("initSiteDir sets TOVU_SITE_DIR to the folder being created, closing the same cwd-crash buildServeEnv already fixed for serve", async () => {
  let capturedEnv: NodeJS.ProcessEnv | undefined;
  await initSiteDir({
    repoRoot: fakeRepoRoot(),
    dir: "/a/new/site",
    baseEnv: {},
    spawnFn: (_command, _args, options) => {
      capturedEnv = options.env;
      return fakeInitChild(0);
    },
  });
  assert.equal(capturedEnv!.TOVU_SITE_DIR, "/a/new/site");
});

test("initSiteDir pins the new site's directory despite an inherited TOVU_SITE_DIR", async () => {
  let capturedEnv: NodeJS.ProcessEnv | undefined;
  await initSiteDir({
    repoRoot: fakeRepoRoot(),
    dir: "/a/new/site",
    baseEnv: { TOVU_SITE_DIR: "/operator/pinned" },
    spawnFn: (_command, _args, options) => {
      capturedEnv = options.env;
      return fakeInitChild(0);
    },
  });
  assert.equal(capturedEnv!.TOVU_SITE_DIR, "/a/new/site");
});

/** Runs `body` and returns every uncaught exception raised until its child and token stream have closed. */
async function uncaughtDuring(body: () => Promise<unknown>): Promise<Error[]> {
  const caught: Error[] = [];
  const listener = (error: Error): void => void caught.push(error);
  process.on("uncaughtException", listener);
  try {
    await body();
  } finally {
    process.off("uncaughtException", listener);
  }
  return caught;
}

// Codex review 2026-09-29 run2 #2: the token map was written to the child's stdin with no stream
// `error` listener. A child that exits before reading it (an older CLI rejecting the flag, a
// startup crash) turned the write into an uncaught EPIPE — which crashes the Electron main process.
test("initSiteDir: a real child that exits before reading the tokens rejects the create instead of crashing on EPIPE", async () => {
  let result: unknown;
  let childClosed!: Promise<unknown>;
  let stdinClosed!: Promise<unknown>;
  const uncaught = await uncaughtDuring(async () => {
    result = await initSiteDir({
      repoRoot: fakeRepoRoot(),
      dir: "/a/new/site",
      baseEnv: {},
      agentPluginTokens: { supabase: "t".repeat(4 * 1024 * 1024) },
      spawnFn: (_command, _args, options) => {
        // Spelled as a literal (not `options.stdio`) so `spawn` types the child's streams as non-null.
        assert.deepEqual(options.stdio, ["pipe", "pipe", "pipe"]);
        const child = spawn(process.execPath, ["-e", "process.stderr.write('tovu: UNKNOWN_OPTION: --agent-plugin-tokens-stdin\\n'); process.exit(2)"], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        childClosed = once(child, "close");
        // Do not reject on the expected EPIPE: closure, after stream error delivery, is the signal.
        stdinClosed = new Promise(resolve => child.stdin.once("close", resolve));
        return child;
      },
    }).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await Promise.all([childClosed, stdinClosed]);
  });
  assert.deepEqual(uncaught.map((error) => error.message), []);
  assert.equal(result, "tovu init failed for /a/new/site: UNKNOWN_OPTION: --agent-plugin-tokens-stdin");
});

test("initSiteDir: tokens that never reached the child fail the create even when the child exits 0", async () => {
  const child = Object.assign(fakeInitChild(0), { stdin: new Writable({ write: (_chunk, _encoding, callback) => callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })) }) });
  const stdinClosed = new Promise(resolve => child.stdin.once("close", resolve));
  let result: unknown;
  const uncaught = await uncaughtDuring(async () => {
    result = await initSiteDir({
      repoRoot: fakeRepoRoot(),
      dir: "/a/new/site",
      baseEnv: {},
      agentPluginTokens: { supabase: "sbp_token" },
      spawnFn: () => child,
    }).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await stdinClosed;
  });
  assert.deepEqual(uncaught.map((error) => error.message), []);
  assert.equal(result, "tovu init for /a/new/site could not receive its Agent Plugin tokens: write EPIPE");
});

test("initSiteDir names the create credentials, not the tokens, when a chosen password never reached the child", async () => {
  const child = Object.assign(fakeInitChild(0), { stdin: new Writable({ write: (_chunk, _encoding, callback) => callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })) }) });
  const stdinClosed = new Promise(resolve => child.stdin.once("close", resolve));
  const result = await initSiteDir({
    repoRoot: fakeRepoRoot(),
    dir: "/a/new/site",
    baseEnv: {},
    adminPassword: "pw-a",
    spawnFn: () => child,
  }).then(() => "resolved", (error: Error) => error.message);
  await stdinClosed;
  assert.equal(result, "tovu init for /a/new/site could not receive its create credentials: write EPIPE");
});

test("initSiteDir creates a complete blank site with the requested name through Tovu's actual CLI", async (t) => {
  // The checkout's own root (src -> apps/desktop -> apps -> repo), not a literal path: a
  // machine-specific absolute path exists on one laptop and nowhere else, CI runners included.
  // Use the checkout's source CLI, as desktop development does: the desktop build only builds its
  // preload and renderer, so root dist can be stale even after that build succeeds.
  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
  const parent = tempDir();
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, "created-site");
  // Keep the CLI's shared settings/catalog and any app-data databases inside this fixture too.
  const fixtureEnv = { ...process.env, HOME: parent, USERPROFILE: parent, XDG_CONFIG_HOME: path.join(parent, "config"),
    XDG_DATA_HOME: path.join(parent, "data"), APPDATA: path.join(parent, "appdata"), LOCALAPPDATA: path.join(parent, "localappdata"),
    TOVU_SITES_HOME: path.join(parent, "sites"), TOVU_SITE_ROOTS: "" };
  await initSiteDir({ repoRoot, dir: target, name: "Created By Test", cliMode: "source", baseEnv: fixtureEnv });

  assert.equal(classifySiteDir({ dir: target }), "site");
  const { siteId } = JSON.parse(fs.readFileSync(path.join(target, ".site-meta.json"), "utf8"));
  // The shared workspace owns DB placement (data.nosync or app-data), not the desktop shell.
  const workspace = createSitesWorkspace({}, { homeDir: parent, env: fixtureEnv, cwd: repoRoot });
  const contentDbPath = workspace.databasePath({ dir: target, id: siteId, filename: "content.db" });
  assert.equal(fs.existsSync(contentDbPath), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, "config.json"), "utf8")).name, "Created By Test");
  const db = new DatabaseSync(contentDbPath, { readOnly: true });
  try {
    // Posts and pages share this table; only the template-owned Blog listing ships without
    // sample content, so the starter's Blog links resolve (4889f880aa).
    // node:sqlite rows are null-prototype objects; spread them so deepStrictEqual compares fields only.
    assert.deepEqual(db.prepare("SELECT id, kind, slug, template_choice FROM posts").all().map(row => ({ ...row })), [
      { id: "page-blog", kind: "page", slug: "blog", template_choice: "listing-default.html" },
    ]);
  } finally {
    db.close();
  }
});

test("classifySiteDirSafely answers 'unreadable' where classifySiteDir throws, and agrees everywhere else", () => {
  const base = tempDir();
  const notADirectory = path.join(base, "a-plain-file");
  fs.writeFileSync(notADirectory, "x");

  assert.throws(() => classifySiteDir({ dir: notADirectory }), { code: "ENOTDIR" }, "the picker path must keep throwing — an operator who chose this folder needs the error");
  assert.equal(classifySiteDirSafely({ dir: notADirectory }), "unreadable");

  const site = fakeSiteDir();
  const empty = tempDir();
  assert.equal(classifySiteDirSafely({ dir: site }), classifySiteDir({ dir: site }));
  assert.equal(classifySiteDirSafely({ dir: empty }), classifySiteDir({ dir: empty }));
});

test("existingRecentSiteDirs skips a remembered path that is now a FILE instead of aborting", () => {
  // D-01, arm 1 — and the one with no guard at all. This list is `projectDeps.recentSiteDirs`,
  // called from `rescanSites` inside the `whenReady()` chain whose only handler is
  // `reportBootFailure`: one bad MRU entry used to quit the app before any window existed.
  const statePath = tempStatePath();
  const alive = fakeSiteDir();
  const replacedByAFile = path.join(tempDir(), "was-a-site-now-a-file");
  fs.writeFileSync(replacedByAFile, "the operator replaced their site folder with a file");

  rememberSiteDir({ statePath, dir: replacedByAFile });
  rememberSiteDir({ statePath, dir: alive });

  assert.deepEqual(existingRecentSiteDirs({ statePath }), [alive]);
});

test("resolveDevFallback reports an unreadable candidate as rejected rather than throwing", () => {
  // D-01, arm 3: own-server mode's `resolveStartupSiteDirs` runs this in the same boot chain. A
  // candidate nobody picked must be turned DOWN, not allowed to take the launch with it.
  const notADirectory = path.join(tempDir(), "sites-tovu-com-is-a-file-now");
  fs.writeFileSync(notADirectory, "x");

  const resolved = resolveDevFallback({ devFallbackDir: notADirectory });

  assert.equal(resolved.useDir, null);
  assert.equal(resolved.rejected!.kind, "unreadable");
  assert.equal(resolved.rejected!.dir, notADirectory);
});

// ---------------------------------------------------------------------------------------------
// A damaged recent-sites file (2026-09-20). A convenience cache, so it may start over — but never
// by silently writing over the damaged bytes, and never by failing the open that is remembering.
// ---------------------------------------------------------------------------------------------

/** Every `<file>.corrupt-<ms>` beside `filePath`, by full path. */
function asideCopies(filePath: string): string[] {
  const dir = path.dirname(filePath);
  return fs.readdirSync(dir).filter((name) => name.startsWith(`${path.basename(filePath)}.corrupt-`)).map((name) => path.join(dir, name));
}

/** A recent-sites file cut off partway through its write. */
function writeTornState(statePath: string): string {
  const torn = JSON.stringify({ recentSiteDirs: ["/sites/a", "/sites/b"] }, null, 2).slice(0, 30);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, torn);
  return torn;
}

test("rememberSiteDir over a torn recent-sites file moves the damaged bytes aside instead of silently writing over them", (t) => {
  const statePath = tempStatePath();
  const torn = writeTornState(statePath);
  const errors = t.mock.method(console, "error", () => {});

  assert.deepEqual(rememberSiteDir({ statePath, dir: "/sites/new" }), ["/sites/new"]);
  t.mock.restoreAll();

  const aside = asideCopies(statePath);
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(aside[0]!, "utf8"), torn, "the damaged bytes survive, byte for byte");
  assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { recentSiteDirs: ["/sites/new"] });
  assert.deepEqual(errors.mock.calls.map((call) => call.arguments[0]), [
    `tovu desktop: recent-sites list ${statePath} was unreadable (torn or corrupt). Moved it aside to ${aside[0]}; the recently opened sites it listed are only in that copy now.`,
  ]);
});

test("a torn recent-sites file that cannot be moved aside is left untouched, and remembering still does not throw", (t) => {
  const statePath = tempStatePath();
  const torn = writeTornState(statePath);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  });

  assert.deepEqual(rememberSiteDir({ statePath, dir: "/sites/new" }), ["/sites/new"]);
  t.mock.restoreAll();

  assert.equal(fs.readFileSync(statePath, "utf8"), torn);
  assert.deepEqual(fs.readdirSync(path.dirname(statePath)), [path.basename(statePath)], "no temp file, no aside copy, no lock left behind");
  // Jini words the reason: its pinned release prints the error's own text, its next one a fixed label.
  const notices = ["Error: EACCES: permission denied", "Error(EACCES)"].map((reason) =>
    `tovu desktop: recent-sites list ${statePath} is unreadable and could not be moved aside (${reason}). Left untouched; nothing was written over it.`);
  const logged = errors.mock.calls.map((call) => call.arguments[0]);
  assert.equal(logged.length, 1);
  assert.ok(notices.includes(String(logged[0])), `unexpected notice: ${String(logged[0])}`);
});

test("a recent-sites write that dies partway leaves the previous file whole", (t) => {
  const statePath = tempStatePath();
  rememberSiteDir({ statePath, dir: "/sites/a" });
  const before = fs.readFileSync(statePath, "utf8");
  const realWrite = fs.writeFileSync;
  const crash = t.mock.method(fs, "writeFileSync", (target: fs.PathOrFileDescriptor, data: string) => {
    realWrite(target, data.slice(0, 10));
    throw new Error("simulated crash mid-write");
  });

  assert.throws(() => rememberSiteDir({ statePath, dir: "/sites/b" }), /simulated crash mid-write/);
  crash.mock.restore();

  assert.equal(crash.mock.callCount(), 1);
  assert.equal(fs.readFileSync(statePath, "utf8"), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { recentSiteDirs: ["/sites/a"] });
});

test("a crash between the recent-sites temp write and the rename leaves the previous file whole", (t) => {
  const statePath = tempStatePath();
  rememberSiteDir({ statePath, dir: "/sites/a" });
  const before = fs.readFileSync(statePath, "utf8");
  const crash = t.mock.method(fs, "renameSync", () => {
    throw new Error("simulated crash before rename");
  });

  assert.throws(() => rememberSiteDir({ statePath, dir: "/sites/b" }), /simulated crash before rename/);
  crash.mock.restore();

  assert.equal(crash.mock.callCount(), 1);
  assert.equal(fs.readFileSync(statePath, "utf8"), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { recentSiteDirs: ["/sites/a"] });
});


test("deskfx M1: corrupt markers are refused while legacy null metadata remains admitted", () => {
  const dir = fakeSiteDir();
  try {
    fs.writeFileSync(path.join(dir, "config.json"), "{broken");
    assert.equal(classifySiteDirSafely({ dir }), "incomplete");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "Valid" }));
    fs.writeFileSync(path.join(dir, ".site-meta.json"), "null");
    assert.equal(classifySiteDirSafely({ dir }), "site");
    fs.writeFileSync(path.join(dir, ".site-meta.json"), "[]");
    assert.equal(classifySiteDirSafely({ dir }), "incomplete");
    fs.rmSync(path.join(dir, ".site-meta.json")); fs.mkdirSync(path.join(dir, ".site-meta.json"));
    assert.equal(classifySiteDirSafely({ dir }), "incomplete");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("with shared settings, remembering a folder imports the old MRU once and returns the catalog's most-recent-first view", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-desktop-shared-mru-")));
  try {
    const workspace = createSitesWorkspace({}, { homeDir: root, env: {}, platform: "linux", cwd: root, sourceRoots: [] });
    const makeSite = (name: string) => {
      const dir = path.join(root, "sites", name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name }));
      fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: `${name}-id` }));
      return dir;
    };
    const legacy = makeSite("legacy"), older = makeSite("older"), first = makeSite("first"), second = makeSite("second");
    const statePath = path.join(root, "profile", "desktop-state.json");
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    // An MRU written before shared settings: imported, but never opened through the catalog.
    fs.writeFileSync(statePath, JSON.stringify({ recentSiteDirs: [legacy, older] }));

    const afterFirst = rememberSiteDir({ statePath, dir: first }, { workspace });
    assert.equal(afterFirst[0], first, "an opened site outranks ones only imported");
    assert.deepEqual([...afterFirst.slice(1)].sort(), [legacy, older].sort());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const afterSecond = rememberSiteDir({ statePath, dir: second }, { workspace });
    assert.deepEqual(afterSecond.slice(0, 2), [second, first], "most recently opened first");
    assert.deepEqual(existingRecentSiteDirs({ statePath }, { workspace }), afterSecond);
    assert.equal(fs.readFileSync(statePath, "utf8"), JSON.stringify({ recentSiteDirs: [legacy, older] }), "the legacy MRU file is never rewritten");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("initializing an empty folder without a repository root is refused before any spawn or write", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-init-no-repo-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "empty");
  const statePath = path.join(parent, "desktop-state.json");
  fs.mkdirSync(dir);
  let spawns = 0;
  await assert.rejects(adoptSiteDir({ dir, statePath, spawnFn: () => { spawns++; throw new Error("unexpected spawn"); } }), {
    message: "site initialization has no repository root",
  });
  assert.equal(spawns, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(fs.existsSync(statePath), false);
});
