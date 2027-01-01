/**
 * @file Direct tests for `tovu-server.ts`.
 *
 * Self-contained on purpose: the repo's own `npm test` globs are `apps/website/src/**`,
 * `packages/*\/src/**`, `apps/site-chat/src/**` and `development/scripts/**`, so nothing here is
 * ever swept into a repo-wide run. `npm --prefix apps/desktop test` is the only thing that runs it,
 * which keeps `apps/desktop` as deletable as it was before.
 *
 * No real `tovu serve` is ever spawned. `startTovuServer` takes an injectable `spawnFn`, so the
 * supervision contract — ready, boot timeout, premature exit, error-line reporting — is driven
 * against a fake child that can be made to do each of those on demand.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { SpawnOptions } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";

import {
  parseBootLine,
  parseCliErrorLine,
  resolveCliEntry,
  resolveDevCliEntry,
  buildCliSpawnPlan,
  buildCliEnv,
  buildServeEnv,
  allocatePort,
  startTovuServer,
} from "./tovu-server.ts";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

// The same CommonJS resolution `tovu-server.ts` uses, from the same directory, so the expected
// loader path below is derived exactly the way the code under test derives it.
const require = createRequire(import.meta.url);

/** The exact line `apps/website/src/cli/commands/serve.ts` prints (api.spec.md §5). */
const REAL_BOOT_LINE = "tovu serve: dir=/Users/la/Programming/Tovu/sites/tovu-com port=3601 schemaVersion=42 workspaceId=wm2\n";

/** A `ChildProcess` stand-in with just the surface `startTovuServer` touches. */
interface FakeChild extends EventEmitter {
  stdin?: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  pid: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  killed: NodeJS.Signals[];
  kill(signal?: NodeJS.Signals): boolean;
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 424242;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = [];
  child.kill = (signal) => {
    child.killed.push(signal!);
    return true;
  };
  return child;
}

/** Discards mirrored child output so a fake boot line never lands in the test report. */
function silentMirror() {
  return { stdout: new PassThrough(), stderr: new PassThrough() };
}

test('Phase 3 active product config reaches actual darwin/win32 spawn env; inactive launches strip inherited product keys', async () => {
  const repoRoot = makeTempRepo();
  try {
    for (const platform of ['darwin', 'win32'] as const) {
      for (const active of [false, true]) {
        const child = fakeChild(), mirror = silentMirror();
        let env: NodeJS.ProcessEnv | undefined;
        const productTelemetry = { configPath: platform === 'win32' ? 'C:\\fake\\product.json' : '/fake/product.json',
          preferencePath: platform === 'win32' ? 'C:\\fake\\prefs.json' : '/fake/prefs.json', release: 'tovu-desktop@0.0.0-test' };
        const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, platform, mirror,
          baseEnv: { TOVU_PRODUCT_TELEMETRY_CONFIG: 'FAKE_INHERITED', TOVU_PRODUCT_TELEMETRY_PREFS: 'FAKE_INHERITED', TOVU_PRODUCT_RELEASE: 'FAKE_INHERITED' },
          productTelemetry: active ? productTelemetry : undefined,
          spawnFn: (_command, _args, options) => { env = options.env; return child; },
        });
        child.stdout.write('tovu serve: dir=/fake/site port=4321 schemaVersion=58 workspaceId=fake\n');
        await starting;
        assert.ok(env);
        const actual = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('TOVU_PRODUCT_')));
        assert.deepEqual(actual, active ? { TOVU_PRODUCT_TELEMETRY_CONFIG: productTelemetry.configPath,
          TOVU_PRODUCT_TELEMETRY_PREFS: productTelemetry.preferencePath, TOVU_PRODUCT_RELEASE: productTelemetry.release } : {});
        assert.equal(env.TOVU_STOP_ON_STDIN_EOF, platform === 'win32' ? '1' : undefined);
        child.exitCode = 0; child.emit('exit', 0, null);
        child.stdout.destroy(); child.stderr.destroy(); mirror.stdout.destroy(); mirror.stderr.destroy();
      }
    }
  } finally { fs.rmSync(repoRoot, { recursive: true, force: true }); }
});

/** One `startTovuServer`-shaped `spawnFn` call, captured for later assertion. */
interface RecordedSpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

interface MakeTempRepoOptions {
  withCli?: boolean;
  withAdminDist?: boolean;
  withTsCli?: boolean;
  withSiteChatDist?: boolean;
}

function makeTempRepo({ withCli = true, withAdminDist = true, withTsCli = false, withSiteChatDist = true }: MakeTempRepoOptions = {}): string {
  const root = makeTempDir({ prefix: "tovu-desktop-test-" });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ bin: { tovu: "dist/src/cli/main.js" } }));
  if (withCli) {
    fs.mkdirSync(path.join(root, "dist", "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist", "src", "cli", "main.js"), "");
  }
  if (withTsCli) {
    fs.mkdirSync(path.join(root, "apps", "website", "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(root, "apps", "website", "src", "cli", "main.ts"), "");
  }
  if (withAdminDist) {
    fs.mkdirSync(path.join(root, "apps", "admin", "dist"), { recursive: true });
  }
  if (withSiteChatDist) {
    fs.mkdirSync(path.join(root, "apps", "site-chat", "dist"), { recursive: true });
  }
  return root;
}

test("parseBootLine reads dir, port, schemaVersion and workspaceId from serve.ts's startup line", () => {
  assert.deepEqual(parseBootLine({ text: REAL_BOOT_LINE }), {
    dir: "/Users/la/Programming/Tovu/sites/tovu-com",
    port: 3601,
    schemaVersion: 42,
    workspaceId: "wm2",
  });
});

test("parseBootLine tolerates a site dir containing spaces", () => {
  const line = "tovu serve: dir=/Users/la/My Sites/blog port=8080 schemaVersion=7 workspaceId=wm11\n";
  assert.equal(parseBootLine({ text: line })!.dir, "/Users/la/My Sites/blog");
  assert.equal(parseBootLine({ text: line })!.port, 8080);
});

test("parseBootLine returns null until the whole line has arrived", () => {
  assert.equal(parseBootLine({ text: "tovu serve: dir=/tmp/site port=36" }), null);
  assert.equal(parseBootLine({ text: "booting…\n" }), null);
});

test("parseCliErrorLine reads Tovu's single `tovu: <CODE>: <message>` stderr line", () => {
  assert.deepEqual(parseCliErrorLine({ text: "tovu: PORT_IN_USE: Port 3601 is already in use.\n" }), {
    code: "PORT_IN_USE",
    message: "Port 3601 is already in use.",
  });
  assert.equal(parseCliErrorLine({ text: "some unrelated stderr noise\n" }), null);
});

test("resolveCliEntry returns the path bin.tovu names", () => {
  const root = makeTempRepo();
  assert.equal(resolveCliEntry({ repoRoot: root }), path.join(root, "dist", "src", "cli", "main.js"));
});

test("resolveCliEntry fails with a build instruction when the CLI is not built", () => {
  const root = makeTempRepo({ withCli: false });
  assert.throws(() => resolveCliEntry({ repoRoot: root }), /Tovu's CLI is not built.*Run `npm run build` at the repo root first\./s);
});

test("resolveCliEntry fails loudly when the manifest has no bin.tovu", () => {
  const root = makeTempDir({ prefix: "tovu-desktop-test-" });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "no-bin" }));
  assert.throws(() => resolveCliEntry({ repoRoot: root }), /has no "bin\.tovu" field/);
});

test("resolveDevCliEntry returns the CLI's own TypeScript source path", () => {
  const root = makeTempRepo({ withTsCli: true });
  assert.equal(resolveDevCliEntry({ repoRoot: root }), path.join(root, "apps", "website", "src", "cli", "main.ts"));
});

test("resolveDevCliEntry fails loudly when the TS source is missing", () => {
  const root = makeTempRepo({ withTsCli: false });
  assert.throws(() => resolveDevCliEntry({ repoRoot: root }), /Tovu's CLI source is missing/);
});

test("buildCliSpawnPlan defaults to compiled mode with the size flag before the entry", () => {
  const root = makeTempRepo();
  const plan = buildCliSpawnPlan({ repoRoot: root, cliArgs: ["serve", "/tmp/site", "--port", "3601"] });
  assert.equal(plan.command, process.execPath);
  assert.deepEqual(plan.args, ["--optimize-for-size", path.join(root, "dist", "src", "cli", "main.js"), "serve", "/tmp/site", "--port", "3601"]);
});

test("buildCliSpawnPlan in source mode runs the TS entry under --import tsx, never npx", () => {
  const root = makeTempRepo({ withTsCli: true });
  const plan = buildCliSpawnPlan({ repoRoot: root, cliMode: "source", cliArgs: ["serve", "/tmp/site", "--port", "3601"] });
  assert.equal(plan.command, process.execPath);
  assert.deepEqual(plan.args, [
    "--optimize-for-size",
    "--import",
    pathToFileURL(path.join(root, "development", "scripts", "dev-tsx-loader.mjs")).href,
    "--import",
    pathToFileURL(path.join(root, "development", "scripts", "dev-source-maps-off.mjs")).href,
    path.join(root, "apps", "website", "src", "cli", "main.ts"),
    "serve",
    "/tmp/site",
    "--port",
    "3601",
  ]);
  // A bare absolute path is not an ESM URL: Windows reads `C:` as a scheme (ERR_UNSUPPORTED_ESM_URL_SCHEME).
  for (const [index, arg] of plan.args.entries()) {
    if (plan.args[index - 1] === "--import") assert.equal(new URL(arg).protocol, "file:", arg);
  }
});

test("buildServeEnv sets ELECTRON_RUN_AS_NODE so the Electron binary runs the CLI as Node", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
});

test("buildServeEnv points the child at a live admin dev server only when one was resolved", () => {
  const repoRoot = makeTempRepo();
  try {
    const live = buildServeEnv({ repoRoot, baseEnv: { TOVU_ADMIN_DEV_PROXY_URL: "http://127.0.0.1:1111" }, adminDevProxyUrl: "http://127.0.0.1:5173" });
    assert.equal(live.TOVU_ADMIN_DEV_PROXY_URL, "http://127.0.0.1:5173", "the resolved dev server overrides an inherited value");
    for (const adminDevProxyUrl of ["", null, undefined]) {
      const env = buildServeEnv({ repoRoot, baseEnv: {}, adminDevProxyUrl });
      assert.equal("TOVU_ADMIN_DEV_PROXY_URL" in env, false, String(adminDevProxyUrl));
    }
  } finally { fs.rmSync(repoRoot, { recursive: true, force: true }); }
});

test("buildServeEnv states the packaged-desktop fact only when main supplied it, never an inherited copy", () => {
  const repoRoot = makeTempRepo();
  try {
    const inherited = { TOVU_PACKAGED_DESKTOP: "1" };
    assert.equal(buildServeEnv({ repoRoot, baseEnv: inherited, isPackaged: true }).TOVU_PACKAGED_DESKTOP, "1");
    assert.equal(buildServeEnv({ repoRoot, baseEnv: inherited, isPackaged: false }).TOVU_PACKAGED_DESKTOP, "0");
    assert.equal("TOVU_PACKAGED_DESKTOP" in buildServeEnv({ repoRoot, baseEnv: inherited }), false);
  } finally { fs.rmSync(repoRoot, { recursive: true, force: true }); }
});

test("buildServeEnv passes the installed recording preference selected for this launch", () => {
  const repoRoot = makeTempRepo();
  try {
    const baseEnv = { TOVU_DESKTOP_FAILURE_RECORDS: "0" };
    assert.equal(buildServeEnv({ repoRoot, baseEnv, localFailureRecords: true }).TOVU_DESKTOP_FAILURE_RECORDS, "1");
    assert.equal(buildServeEnv({ repoRoot, baseEnv, localFailureRecords: false }).TOVU_DESKTOP_FAILURE_RECORDS, "0");
    assert.equal(buildServeEnv({ repoRoot, baseEnv }).TOVU_DESKTOP_FAILURE_RECORDS, undefined);
  } finally { fs.rmSync(repoRoot, { recursive: true, force: true }); }
});

test("buildServeEnv mints a daemon token, because `tovu serve` never does and the gate is fail-closed", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.match(env.TOVU_AGENT_DAEMON_TOKEN!, /^[0-9a-f]{64}$/);
  const other = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.match(other.TOVU_AGENT_DAEMON_TOKEN!, /^[0-9a-f]{64}$/);
  assert.notEqual(env.TOVU_AGENT_DAEMON_TOKEN, other.TOVU_AGENT_DAEMON_TOKEN);
});

test("buildServeEnv keeps an operator-set daemon token instead of replacing it", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: { TOVU_AGENT_DAEMON_TOKEN: "operator-token" } });
  assert.equal(env.TOVU_AGENT_DAEMON_TOKEN, "operator-token");
});

// LAN-bind plan (2026-09-23): every desktop client dials 127.0.0.1 literally, so any other
// TOVU_HOST value would break the desktop's own child, exactly like PORT above.
test("buildServeEnv pins TOVU_HOST to 127.0.0.1, like the PORT drop", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.equal(env.TOVU_HOST, "127.0.0.1");
});

test("buildServeEnv overwrites an inherited TOVU_HOST -- a developer's shell export must never put a desktop site on the LAN", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: { TOVU_HOST: "0.0.0.0" } });
  assert.equal(env.TOVU_HOST, "127.0.0.1");
});

// LAN-bind plan (2026-09-23) Slice 3: a desktop-spawned site must never keep the default owner
// account `admin`/`tovu-dev` -- see buildCliEnv's own doc for the full incident (that default is
// LAN-reachable once Slices 1-2 aren't in play, and even loopback-only it is reachable to any other
// local process). Set in buildCliEnv (not buildServeEnv) so BOTH the `init` spawn
// (site-dir-store.ts's initSiteDir) and the `serve` spawn (buildServeEnv, below) get it.
test("buildCliEnv seeds TOVU_ADMIN_USER=admin and a random 64-hex TOVU_ADMIN_PASSWORD", () => {
  const env = buildCliEnv({ baseEnv: {}, siteDir: "/s" });
  assert.equal(env.TOVU_ADMIN_USER, "admin");
  assert.match(env.TOVU_ADMIN_PASSWORD!, /^[0-9a-f]{64}$/);
});

test("buildCliEnv overwrites an inherited TOVU_ADMIN_USER/TOVU_ADMIN_PASSWORD pair, including the default tovu-dev password -- a PAIR, like TOVU_HOST above, not merely defaulted like the daemon token", () => {
  const env = buildCliEnv({ baseEnv: { TOVU_ADMIN_PASSWORD: "tovu-dev", TOVU_ADMIN_USER: "x" }, siteDir: "/s" });
  assert.equal(env.TOVU_ADMIN_USER, "admin");
  assert.notEqual(env.TOVU_ADMIN_PASSWORD, "tovu-dev");
  assert.match(env.TOVU_ADMIN_PASSWORD!, /^[0-9a-f]{64}$/);
});

test("buildCliEnv gives two calls two different random passwords", () => {
  const a = buildCliEnv({ baseEnv: {}, siteDir: "/s" });
  const b = buildCliEnv({ baseEnv: {}, siteDir: "/s" });
  assert.notEqual(a.TOVU_ADMIN_PASSWORD, b.TOVU_ADMIN_PASSWORD);
});

test("buildServeEnv's explicit desktopCredential still wins over buildCliEnv's own random pair -- the existing override below buildCliEnv's call", () => {
  const env = buildServeEnv({
    repoRoot: makeTempRepo(),
    baseEnv: {},
    desktopCredential: { username: "tovu-desktop", password: "explicit-shell-password" },
  });
  assert.equal(env.TOVU_ADMIN_USER, "tovu-desktop");
  assert.equal(env.TOVU_ADMIN_PASSWORD, "explicit-shell-password");
});

test("buildServeEnv with no desktopCredential still gets buildCliEnv's random TOVU_ADMIN_PASSWORD, never the default tovu-dev", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.equal(env.TOVU_ADMIN_USER, "admin");
  assert.notEqual(env.TOVU_ADMIN_PASSWORD, "tovu-dev");
  assert.match(env.TOVU_ADMIN_PASSWORD!, /^[0-9a-f]{64}$/);
});

test("buildServeEnv drops inherited PORT, TOVU_DB, TOVU_CONTENT_DB and TOVU_CHAT_DB", () => {
  const env = buildServeEnv({
    repoRoot: makeTempRepo(),
    baseEnv: { PORT: "3000", TOVU_DB: "memory", TOVU_CONTENT_DB: "/somewhere/else.db", TOVU_CHAT_DB: "/somewhere/chat.db" },
  });
  assert.equal("PORT" in env, false);
  assert.equal("TOVU_DB" in env, false);
  assert.equal("TOVU_CONTENT_DB" in env, false);
  assert.equal("TOVU_CHAT_DB" in env, false);
});

// REGRESSION: fails if `delete env.TOVU_PUBLIC_URL` is removed from buildServeEnv.
test("buildServeEnv drops only the inherited public origin while preserving credentials and other vars", () => {
  const baseEnv = {
    TOVU_PUBLIC_URL: "https://localhost:3000",
    TOVU_SITE_KEY: "test-site-key",
    TOVU_AGENT_DAEMON_TOKEN: "test-daemon-token",
    CUSTOM_SITE_VAR: "keep-me",
    PATH: "/usr/bin",
  };
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv });
  assert.equal(Object.hasOwn(env, "TOVU_PUBLIC_URL"), false);
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key !== "TOVU_PUBLIC_URL") assert.equal(env[key], value, `${key} must still reach the site`);
  }
  assert.equal(baseEnv.TOVU_PUBLIC_URL, "https://localhost:3000", "the desktop's own env must not be mutated");
});

test("buildServeEnv points TOVU_ADMIN_DIST at the built admin, working around app.ts's dist off-by-one", () => {
  const root = makeTempRepo();
  const env = buildServeEnv({ repoRoot: root, baseEnv: {} });
  assert.equal(env.TOVU_ADMIN_DIST, path.join(root, "apps", "admin", "dist"));
});

test("buildServeEnv leaves TOVU_ADMIN_DIST unset when the admin has never been built", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo({ withAdminDist: false }), baseEnv: {} });
  assert.equal(env.TOVU_ADMIN_DIST, undefined);
});

test("buildServeEnv keeps an operator-set TOVU_ADMIN_DIST", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: { TOVU_ADMIN_DIST: "/custom/admin" } });
  assert.equal(env.TOVU_ADMIN_DIST, "/custom/admin");
});

// `app.ts:1340` reads TOVU_SITE_CHAT_DIST and falls back to the SAME six-levels-up path that
// overshoots from `dist/` as the admin's `:1316` does, and `Dockerfile:170-171` sets both. This
// function set only the admin half until 2026-09-11, so `/site-chat` answered 503 in every
// compiled-mode run — a bug that existed independently of packaging.
test("buildServeEnv points TOVU_SITE_CHAT_DIST at the built site-chat bundle, the half that used to be missing", () => {
  const root = makeTempRepo();
  const env = buildServeEnv({ repoRoot: root, baseEnv: {} });
  assert.equal(env.TOVU_SITE_CHAT_DIST, path.join(root, "apps", "site-chat", "dist"));
});

test("buildServeEnv leaves TOVU_SITE_CHAT_DIST unset when site-chat has never been built", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo({ withSiteChatDist: false }), baseEnv: {} });
  assert.equal(env.TOVU_SITE_CHAT_DIST, undefined);
});

test("buildServeEnv keeps an operator-set TOVU_SITE_CHAT_DIST", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: { TOVU_SITE_CHAT_DIST: "/custom/site-chat" } });
  assert.equal(env.TOVU_SITE_CHAT_DIST, "/custom/site-chat");
});

test("buildServeEnv sets TOVU_SITE_DIR to the site being served — app.ts's own module-load-time createApp() falls back to a cwd-relative default otherwise, confirmed to crash when own-server mode's cwd has no sites/tovu-com", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: {} });
  assert.equal(env.TOVU_SITE_DIR, "/Users/x/my-site");
});

test("buildServeEnv pins TOVU_SITE_DIR to the requested site despite an inherited selection", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: { TOVU_SITE_DIR: "/operator/pinned" } });
  assert.equal(env.TOVU_SITE_DIR, "/Users/x/my-site");
});

// Regression for the 2026-09-19 live blocker: the Publish Content dialog's Connect button reported
// "No live site is set up yet" for a site that HAD been deployed, because
// `features/publish-trust`'s committed-config resolution (`.github/workflows/fly-deploy.yml`, `deploy/publish-trust.json`)
// fell back to the bare `process.cwd()` — the repo root for a normal `tovu serve`, but own-server
// mode's cwd is wherever opened Electron, same class of gap as the `TOVU_SITE_DIR` pair above.
test("buildServeEnv sets TOVU_REPO_ROOT to the repo root", () => {
  const root = makeTempRepo();
  const env = buildServeEnv({ repoRoot: root, baseEnv: {} });
  assert.equal(env.TOVU_REPO_ROOT, root);
});

test("buildServeEnv keeps an operator-set TOVU_REPO_ROOT instead of replacing it", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: { TOVU_REPO_ROOT: "/operator/pinned-root" } });
  assert.equal(env.TOVU_REPO_ROOT, "/operator/pinned-root");
});

// The three tests below are the regression for the 2026-09-12 live blocker: EVERY assistant turn in
// the packaged app died ~13ms after starting, with no reply and no error, because the agent daemon
// `tovu serve` spawns runs each turn in `process.env.TOVU_AGENT_CWD ?? process.cwd()`
// (`apps/website/src/server/inbound/assistant/agent-daemon-server.ts`) and nothing in this shell
// ever set that variable. A macOS app launched from Finder/dock has cwd `/`; `tovu serve` inherits
// it and the daemon inherits it from there, so the daemon's per-run `.mcp.json` write landed on the
// read-only root and the executor failed the run before spawn:
//
//   AgentExecutor: could not write .mcp.json for agent "claude":
//   EROFS: read-only file system, open '/.mcp.jini-<runId>.json'
//
// Measured, not inferred: the owner's live daemon reported cwd `/` (`lsof -a -p <pid> -d cwd`) and
// three consecutive runs ended `failed` with `code=null, signal=null`; the same packaged daemon
// binary launched from a writable cwd streamed a reply.
test("buildServeEnv pins TOVU_AGENT_CWD to the site being served, so the daemon never falls back to this app's own cwd", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: {} });
  assert.equal(env.TOVU_AGENT_CWD, "/Users/x/my-site");
});

// The load-bearing half. The assertion above passes for a wrong-but-plausible implementation that
// forwards `process.cwd()`, or one that leaves the variable unset on the belief that the child's own
// inherited cwd is good enough — which is the exact bug. This asserts what must NOT be true: the
// child's env must not hand the daemon a value that resolves to the LAUNCHER's directory, and must
// not leave it absent, because absent is what produced `/`.
test("buildServeEnv's TOVU_AGENT_CWD is the site dir and NOT this process's cwd — an unset or inherited value is the `/` bug", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: {} });
  assert.notEqual(env.TOVU_AGENT_CWD, undefined);
  assert.notEqual(env.TOVU_AGENT_CWD, "");
  assert.notEqual(env.TOVU_AGENT_CWD, process.cwd());
  assert.notEqual(env.TOVU_AGENT_CWD, "/");
});

// The equivalence invariant, stated as such. A fix in this area was twice declared "verified
// working" on 2026-08-29 and was still wrong, because its test pinned the daemon's PORT while the
// broken axis was which SITE the daemon had opened. The same trap applies here one layer down: a
// run that reaches the agent proves only that its cwd was WRITABLE, not that it was the right
// directory, and `/tmp` is writable. So this asserts the identity that actually matters — the
// agent's working directory tracks whichever site is being served — by driving two different sites
// through the same function. A value hardcoded to one site, or copied from somewhere that happens
// to be writable, passes every other test in this group and fails this one.
test("TOVU_AGENT_CWD tracks the site being served — writable is not the same claim as correct", () => {
  const root = makeTempRepo();
  assert.equal(buildServeEnv({ repoRoot: root, siteDir: "/Users/x/site-one", baseEnv: {} }).TOVU_AGENT_CWD, "/Users/x/site-one");
  assert.equal(buildServeEnv({ repoRoot: root, siteDir: "/Users/x/site-two", baseEnv: {} }).TOVU_AGENT_CWD, "/Users/x/site-two");
});

// The two variables must name the SAME site. `TOVU_SITE_DIR` is what the daemon opens its database
// from and `TOVU_AGENT_CWD` is where its agent runs; a shell that disagreed with itself would hand
// the agent one site's filesystem while the tools it calls read another site's rows — the quiet
// wrong-site failure catalogued on 2026-08-29, reintroduced on a second axis.
test("TOVU_AGENT_CWD and TOVU_SITE_DIR name the same site, so the agent's filesystem and the daemon's database cannot disagree", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: {} });
  assert.equal(env.TOVU_AGENT_CWD, env.TOVU_SITE_DIR);
});

test("buildServeEnv pins TOVU_AGENT_CWD to the requested site despite an inherited working directory", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), siteDir: "/Users/x/my-site", baseEnv: { TOVU_AGENT_CWD: "/operator/pinned" } });
  assert.equal(env.TOVU_AGENT_CWD, "/Users/x/my-site");
});

// S4 (plan-desktop-bundled-npx-2026-09-24.md §6): `main.ts`'s own `writeNodeToolchain` call hands
// this function the two-key env contract `@jini-ai/desktop-host/shell/node-toolchain`'s `buildNodeToolchainEnv` returns.
// Merged in, not layered underneath `baseEnv`, so a stale inherited value from another checkout
// (dev shells routinely carry exports from a previous session) can never survive a launch that
// minted its own toolchain.
test("buildServeEnv merges nodeToolchainEnv's two variables into the child env", () => {
  const env = buildServeEnv({
    repoRoot: makeTempRepo(),
    baseEnv: {},
    nodeToolchainEnv: { TOVU_NODE_TOOLCHAIN_DIR: "/toolchain", TOVU_BUNDLED_NPM_ROOT: "/npm-root" },
  });
  assert.equal(env.TOVU_NODE_TOOLCHAIN_DIR, "/toolchain");
  assert.equal(env.TOVU_BUNDLED_NPM_ROOT, "/npm-root");
});

test("buildServeEnv sets no TOVU_NODE_TOOLCHAIN_DIR or TOVU_BUNDLED_NPM_ROOT when nodeToolchainEnv is omitted", () => {
  const env = buildServeEnv({ repoRoot: makeTempRepo(), baseEnv: {} });
  assert.equal(env.TOVU_NODE_TOOLCHAIN_DIR, undefined);
  assert.equal(env.TOVU_BUNDLED_NPM_ROOT, undefined);
});

// The load-bearing half: an inherited value must be DELETED, not merely left unmerged, when this
// call passes no nodeToolchainEnv — otherwise a stale dev export naming another checkout's
// toolchain dir would flow straight through to the child (`stdioLaunchResolverFromEnv` would then
// resolve real npm paths that no longer exist on this machine).
test("buildServeEnv deletes an inherited TOVU_NODE_TOOLCHAIN_DIR/TOVU_BUNDLED_NPM_ROOT when nodeToolchainEnv is omitted", () => {
  const env = buildServeEnv({
    repoRoot: makeTempRepo(),
    baseEnv: { TOVU_NODE_TOOLCHAIN_DIR: "/stale/other-checkout", TOVU_BUNDLED_NPM_ROOT: "/stale/npm" },
  });
  assert.equal(env.TOVU_NODE_TOOLCHAIN_DIR, undefined);
  assert.equal(env.TOVU_BUNDLED_NPM_ROOT, undefined);
});

test("allocatePort returns a port that is actually bindable", async () => {
  const port = await allocatePort();
  assert.ok(port > 0 && port < 65536);
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
});

test("startTovuServer resolves with the admin URL for the port the child reports", async () => {
  const child = fakeChild();
  const root = makeTempRepo();
  const started = startTovuServer({
    repoRoot: root,
    siteDir: "/tmp/site",
    port: 3602,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);

  const handle = await started;
  assert.equal(handle.port, 3601);
  assert.equal(handle.origin, "http://127.0.0.1:3601");
  assert.equal(handle.adminUrl, "http://127.0.0.1:3601/admin/");
  assert.equal(handle.workspaceId, "wm2");
  assert.equal(handle.schemaVersion, 42);
});

test("startTovuServer redacts split secret values on both mirrored streams", async () => {
  const child = fakeChild();
  const mirror = silentMirror();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror, spawnFn: () => child });
  const key = "sk-ant-api03-" + "x".repeat(90);
  for (const stream of [child.stdout, child.stderr]) {
    stream.write(`key ${key.slice(0, 20)}`);
    stream.write(`${key.slice(20)}\n`);
  }
  child.stdout.write(REAL_BOOT_LINE);
  await started;
  // Jini's built-in sk_key rule precedes its generic credential-shape rules.
  assert.equal(mirror.stdout.read()?.toString(), `key [REDACTED:sk_key]\n${REAL_BOOT_LINE.replace(`/Users/${path.basename(os.homedir())}`, "/Users/<USER>")}`);
  assert.equal(mirror.stderr.read()?.toString(), "key [REDACTED:sk_key]\n");
});

test("startTovuServer passes the site dir and port through as `serve <dir> --port <n>`", async () => {
  const child = fakeChild();
  const root = makeTempRepo();
  let recorded: RecordedSpawnCall | undefined;
  const started = startTovuServer({
    repoRoot: root,
    siteDir: "/tmp/my-site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: (command, args, options) => {
      recorded = { command, args, options };
      return child;
    },
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  assert.equal(handle.ownerSignInCapability, recorded!.options.env?.TOVU_DESKTOP_OWNER_SIGNIN);
  assert.match(handle.ownerSignInCapability!, /^[a-f0-9]{64}$/);

  assert.equal(recorded!.command, process.execPath);
  assert.deepEqual(recorded!.args, [
    "--optimize-for-size",
    path.join(root, "dist", "src", "cli", "main.js"),
    "serve",
    "/tmp/my-site",
    "--port",
    "3601",
  ]);
  // Own process group, so the SIGKILL escalation can reap the agent daemon `tovu serve` spawns.
  assert.equal(recorded!.options.detached, true);
  // Windows pops a console window for every detached child without this (plan item W6); inert on
  // POSIX, so this assertion is the same on every platform this test runs on.
  assert.equal(recorded!.options.windowsHide, true);
});

// The sink, not the primitive. `buildServeEnv` returning the right value proves nothing on its own:
// the defect class this repo keeps hitting is a correct helper whose call site never passes its
// result on. This asserts the variable is in the env the REAL spawn receives, through the one code
// path `main.ts` actually uses.
test("startTovuServer hands the spawned `tovu serve` a TOVU_AGENT_CWD, so the daemon it starts runs agents in the site dir rather than `/`", async () => {
  const child = fakeChild();
  let recorded: SpawnOptions | undefined;
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/my-site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: (command, args, options) => {
      recorded = options;
      return child;
    },
  });
  child.stdout.write(REAL_BOOT_LINE);
  await started;

  assert.equal(recorded!.env!.TOVU_AGENT_CWD, "/tmp/my-site");
  // No `cwd` is passed to `spawn` — the fix is the explicit env var the server already reads, not a
  // change to the child's own working directory, which other code resolves the site from.
  assert.equal(recorded!.cwd, undefined);
});

test("two concurrent desktop launches deliver different site roots and no inherited installed-store overrides to spawn", async () => {
  const root = makeTempRepo();
  const parent = Object.freeze({ TOVU_PLUGINS_DIR: "/shared/plugins", TOVU_SKILLS_DIR: "/shared/skills",
    TOVU_AGENT_PLUGINS_DIR: "/shared/agent-plugins", TOVU_SITE_DIR: "/shared/site", TOVU_AGENT_CWD: "/shared/site" });
  const envs: NodeJS.ProcessEnv[] = [];
  const children = [fakeChild(), fakeChild()];
  const siteDirs = ["/tmp/site-alpha", "/tmp/site-beta"];
  const pending = siteDirs.map((siteDir, index) => startTovuServer({ repoRoot: root, siteDir,
    port: 3601 + index, baseEnv: parent, mirror: silentMirror(), spawnFn: (_command, _args, options) => {
      envs.push(options.env!);
      return children[index]!;
    } }));
  children.forEach((child, index) => child.stdout.write(`tovu serve: dir=${siteDirs[index]} port=${3601 + index} schemaVersion=42 workspaceId=workspace-local\n`));
  const handles = await Promise.all(pending);
  assert.deepEqual(handles.map(handle => handle.port), [3601, 3602]);
  envs.forEach((env, index) => {
    assert.equal(env.TOVU_SITE_DIR, siteDirs[index]);
    assert.equal(env.TOVU_AGENT_CWD, siteDirs[index]);
    for (const key of ["TOVU_PLUGINS_DIR", "TOVU_SKILLS_DIR", "TOVU_AGENT_PLUGINS_DIR"]) assert.equal(env[key], undefined);
  });
  assert.equal(parent.TOVU_SITE_DIR, "/shared/site");
});

test("startTovuServer in source mode runs the TS entry under --import tsx instead of the compiled CLI", async () => {
  const child = fakeChild();
  const root = makeTempRepo({ withTsCli: true });
  let recorded: RecordedSpawnCall | undefined;
  const started = startTovuServer({
    repoRoot: root,
    siteDir: "/tmp/my-site",
    port: 3601,
    baseEnv: {},
    cliMode: "source",
    mirror: silentMirror(),
    spawnFn: (command, args, options) => {
      recorded = { command, args, options };
      return child;
    },
  });
  child.stdout.write(REAL_BOOT_LINE);
  await started;

  assert.equal(recorded!.command, process.execPath);
  assert.deepEqual(recorded!.args, [
    "--optimize-for-size",
    "--import",
    pathToFileURL(path.join(root, "development", "scripts", "dev-tsx-loader.mjs")).href,
    "--import",
    pathToFileURL(path.join(root, "development", "scripts", "dev-source-maps-off.mjs")).href,
    path.join(root, "apps", "website", "src", "cli", "main.ts"),
    "serve",
    "/tmp/my-site",
    "--port",
    "3601",
  ]);
});

test("startTovuServer reads the boot line off stderr too, not only stdout", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stderr.write(REAL_BOOT_LINE);
  assert.equal((await started).port, 3601);
});

test("startTovuServer reports Tovu's own error code when the child dies before binding", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stderr.write("tovu: PORT_IN_USE: Port 3601 is already in use.\n");
  child.exitCode = 4;
  child.emit("exit", 4, null);

  await assert.rejects(started, /tovu serve failed: PORT_IN_USE: Port 3601 is already in use\./);
});

test("startTovuServer reports the safe output tail when the child dies without an error line", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stderr.write("Error: ERR_DLOPEN_FAILED\n");
  child.exitCode = 1;
  child.emit("exit", 1, null);

  await assert.rejects(started, /exited \(code 1\) before reporting a port\.\nError: ERR_DLOPEN_FAILED/);
});

test("startTovuServer times out and kills the child when no boot line ever arrives", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    readyTimeoutMs: 20,
    stopGraceMs: 20,
  });
  // The stop path waits for a real exit; grant one so the rejection is not gated on SIGKILL.
  setTimeout(() => child.emit("exit", null, "SIGTERM"), 40);

  await assert.rejects(started, /did not report a port within 20ms/);
  assert.deepEqual(child.killed, ["SIGTERM"]);
});

test("startTovuServer's default boot budget outlasts a 60 s cold boot", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child,
    stopGraceMs: 100,
  });
  let settled = false;
  started.then(() => { settled = true; }, () => { settled = true; });

  // The old 60s default times out and sends SIGTERM here; the 180s budget allows this boot.
  t.mock.timers.tick(90_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.deepEqual(child.killed, []);

  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  assert.equal(handle.port, 3601);

  const stopped = handle.stop();
  child.emit("exit", 0, null);
  await stopped;
});

async function assertPidGone(pid: number): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`child ${pid} survived shutdown`);
}

test('boot timeout leaves a real controlled child dead', { skip: process.platform === 'win32', timeout: 6000 }, async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await assert.rejects(startTovuServer({
      repoRoot: makeTempRepo(), siteDir: '/tmp/site', port: 3601, baseEnv: {},
      mirror: silentMirror(), spawnFn: () => child, readyTimeoutMs: 200, stopGraceMs: 100,
    }), /did not report a port within 200ms/);
    await assertPidGone(child.pid!);
  } finally {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch {}
  }
});

// Some Linux containers have a PID 1 that never waits for orphans. Run the unchanged
// process-group assertions under a subreaper so even a killed grandchild loses its PID.
function underChildReaper(mode: string) {
  const reaper = `
import ctypes, os, subprocess, sys
if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
    raise OSError("Cannot adopt orphaned fixture processes")
child = subprocess.Popen(sys.argv[1:])
while True:
    pid, status = os.wait()
    if pid == child.pid:
        sys.exit(os.waitstatus_to_exitcode(status))
`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const loader = new URL("../scripts/resolve-ts-ext.ts", import.meta.url).href;
  const result = spawnSync("python3", ["-c", reaper, process.execPath, "--import", loader,
    "--test-name-pattern", `^POSIX ${mode} escalation`, import.meta.filename, "with-reaper"],
  { env, encoding: "utf8", timeout: 9_500 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`POSIX ${mode} escalation`));
}

for (const mode of ['boot-timeout', 'stop'] as const) {
  test(`POSIX ${mode} escalation reaps an unresponsive child AND its descendant`,
    { skip: process.platform === 'win32', timeout: 10000 }, async () => {
      if (process.platform === "linux" && process.argv[2] !== "with-reaper") return underChildReaper(mode);
      // Both processes install their SIGTERM handler before announcing readiness. A direct-child
      // SIGKILL would leave the descendant alive, so observing both PIDs protects the group kill.
      const descendantCode = "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);";
      const parentCode = `
        const { spawn } = require('node:child_process');
        process.on('SIGTERM', () => {});
        const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(descendantCode)}], { stdio: ['ignore', 'pipe', 'ignore'] });
        descendant.stdout.once('data', () => console.log('descendant:' + descendant.pid));
        setInterval(() => {}, 1000);
      `;
      const child = spawn(process.execPath, ['-e', parentCode], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let descendantPid: number | undefined;
      try {
        const ready = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('fixture did not announce its descendant')), 3000);
          let output = '';
          child.stdout.on('data', (chunk) => {
            output += chunk.toString();
            const match = /descendant:(\d+)/.exec(output);
            if (match) { descendantPid = Number(match[1]); clearTimeout(timer); resolve(); }
          });
          child.once('error', reject);
        });
        await ready;
        const started = startTovuServer({
          repoRoot: makeTempRepo(), siteDir: '/tmp/site', port: 3601, baseEnv: {},
          mirror: silentMirror(), spawnFn: () => child, readyTimeoutMs: 100, stopGraceMs: 100,
          killTree: () => assert.fail('POSIX must not call the Windows tree killer'),
        });
        if (mode === 'boot-timeout') await assert.rejects(started, /did not report a port within 100ms/);
        else {
          child.stdout.emit('data', Buffer.from(REAL_BOOT_LINE));
          const handle = await started;
          await handle.stop();
        }
        await assertPidGone(child.pid!);
        await assertPidGone(descendantPid!);
        assert.equal(child.signalCode, 'SIGKILL', 'the child ignored SIGTERM and must reach escalation');
      } finally {
        try { process.kill(-child.pid!, 'SIGKILL'); } catch {}
        if (descendantPid !== undefined) { try { process.kill(descendantPid, 'SIGKILL'); } catch {} }
      }
    });
}

// win32 has no process groups (plan §3, W7): `process.kill(-pid, "SIGKILL")` would throw there
// (caught, but the agent-daemon grandchild is left orphaned). The two tests below inject the
// platform so both branches are exercised on this Mac, proving `stopChild`'s escalation actually
// branches on `platform` rather than always doing the same thing regardless of what is passed.
test("on win32, the boot-timeout escalation calls the injected killTree(pid) instead of the POSIX process-group signal", async () => {
  const child = fakeChild();
  const killTreeCalls: number[] = [];
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    readyTimeoutMs: 20,
    stopGraceMs: 20,
    platform: "win32",
    killTree: ({ pid }) => killTreeCalls.push(pid),
  });
  // The stop path waits for a real exit; grant one so the rejection is not gated on the escalation.
  setTimeout(() => child.emit("exit", null, "SIGTERM"), 40);

  await assert.rejects(started, /did not report a port within 20ms/);
  // On win32 `child.kill("SIGTERM")` is a forced TerminateProcess of the direct child only, so it
  // is never sent: the tree kill goes first (see the next test for why).
  assert.deepEqual(child.killed, [], "win32 never sends the direct-child-only kill");
  assert.deepEqual(killTreeCalls, [child.pid], "win32 must stop via killTree(pid), not process.kill(-pid) — Windows has no process groups");
});

test("on win32, the tree kill runs even when the direct child dies at once, as it does on Windows", async () => {
  // Node on Windows ignores the signal name and terminates the child immediately. If stop sent that
  // first, `exit` would fire, the escalation timer would be cleared, and the agent-daemon grandchild
  // would be orphaned — the exact W7 failure S7 exists to remove.
  const child = fakeChild();
  child.kill = (signal) => {
    child.killed.push(signal!);
    queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
    return true;
  };
  const killTreeCalls: number[] = [];
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    readyTimeoutMs: 20,
    stopGraceMs: 200,
    platform: "win32",
    killTree: ({ pid }) => {
      killTreeCalls.push(pid);
      queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
    },
  });

  await assert.rejects(started, /did not report a port within 20ms/);
  assert.deepEqual(killTreeCalls, [child.pid]);
});

test("on win32, a failing tree kill falls back to killing the direct child", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    readyTimeoutMs: 20,
    stopGraceMs: 20,
    platform: "win32",
    killTree: () => {
      throw new Error("taskkill: not found");
    },
  });
  setTimeout(() => child.emit("exit", null, "SIGTERM"), 40);

  await assert.rejects(started, /did not report a port within 20ms/);
  assert.deepEqual(child.killed, ["SIGTERM"]);
});

// Windows has no SIGTERM a parent can send: the real child gets a stdin pipe, and Stop closes it so
// `serve.ts` runs its graceful drain (SQLite closes cleanly) before any tree kill.
test("on win32, Stop closes the stdin pipe and waits for the graceful exit instead of tree-killing", async () => {
  const child = fakeChild();
  child.stdin = new PassThrough();
  const killTreeCalls: number[] = [];
  let options: SpawnOptions | undefined;
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror: silentMirror(),
    spawnFn: (_command, _args, spawnOptions) => { options = spawnOptions; return child; },
    platform: "win32",
    killTree: ({ pid }) => killTreeCalls.push(pid),
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  assert.equal((options?.stdio as unknown[])[0], "pipe");
  assert.equal(options?.env?.TOVU_STOP_ON_STDIN_EOF, "1");
  const stopped = handle.stop();
  assert.equal(child.stdin.writableEnded, true, "Stop must close the pipe serve.ts listens on");
  child.emit("exit", 0, null);
  await stopped;
  assert.deepEqual(killTreeCalls, []);
  assert.deepEqual(child.killed, []);
});

test("on win32, a child that ignores its stdin close is tree-killed after the grace", async () => {
  const child = fakeChild();
  child.stdin = new PassThrough();
  const killTreeCalls: number[] = [];
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror: silentMirror(),
    spawnFn: () => child, stopGraceMs: 20, platform: "win32",
    killTree: ({ pid }) => { killTreeCalls.push(pid); queueMicrotask(() => child.emit("exit", null, "SIGKILL")); },
  });
  child.stdout.write(REAL_BOOT_LINE);
  await (await started).stop();
  assert.deepEqual(killTreeCalls, [child.pid]);
});

test("on posix (the default), the boot-timeout escalation never calls an injected killTree", async () => {
  const child = fakeChild();
  const killTreeCalls: number[] = [];
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    readyTimeoutMs: 20,
    stopGraceMs: 20,
    // No `platform` passed — defaults to the real `process.platform`, which is POSIX on every host
    // this suite runs on.
    killTree: ({ pid }) => killTreeCalls.push(pid),
  });
  setTimeout(() => child.emit("exit", null, "SIGTERM"), 40);

  await assert.rejects(started, /did not report a port within 20ms/);
  assert.deepEqual(killTreeCalls, [], "posix must keep using the process-group signal, never the injected killTree");
});

test("the handle's stop() sends SIGTERM so serve.ts runs its own graceful drain", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
    stopGraceMs: 500,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;

  const stopped = handle.stop();
  child.emit("exit", 0, null);
  await stopped;

  assert.deepEqual(child.killed, ["SIGTERM"]);
});

test("Stop stays pending during graceful cleanup and cancels force-kill after the child's exit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  let stopResolved = false;
  const stopped = handle.stop().then(() => { stopResolved = true; });
  t.mock.timers.tick(4_500);
  await Promise.resolve();
  assert.equal(stopResolved, false, "Stop must wait while SQLite cleanup is still in flight");
  assert.deepEqual(child.killed, ["SIGTERM"]);
  child.emit("exit", 0, null);
  await stopped;
  // Crossing the original deadline must not signal a process group that may have been reused.
  t.mock.timers.tick(1_000);
  assert.equal(stopResolved, true);
  assert.deepEqual(child.killed, ["SIGTERM"]);
});

test("forced Stop stays pending after SIGKILL until the delayed exit event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const forced: unknown[] = [];
  t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | number) => { forced.push([pid, signal]); return true; });
  const child = fakeChild();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, platform: "linux", stopGraceMs: 100 });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  let resolved = false;
  const stopped = handle.stop().then(() => { resolved = true; });
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.deepEqual(forced, [[-child.pid, "SIGKILL"]]);
  assert.equal(resolved, false, "requesting SIGKILL is not evidence of exit");
  t.mock.timers.tick(90);
  await Promise.resolve();
  assert.equal(resolved, false);
  child.signalCode = "SIGKILL";
  child.emit("exit", null, "SIGKILL");
  await stopped;
  t.mock.timers.tick(100);
  assert.equal(resolved, true);
  assert.equal(forced.length, 1);
});

/** A booted fake child whose pid disappears before Stop — e.g. reaped between ready and the click. */
function pidlessAfterBoot(): Omit<FakeChild, "pid"> & { pid: number | undefined } {
  return fakeChild();
}

test("posix forced Stop of a child that lost its pid names the missing pid as the timeout's cause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const child = pidlessAfterBoot();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, platform: "linux", stopGraceMs: 100 });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  child.pid = undefined;
  const rejected = assert.rejects(handle.stop(), (error: Error) => {
    assert.equal(error.message, "tovu serve (pid undefined) did not exit within 100ms after forced Stop.");
    assert.equal((error.cause as Error).message, "tovu serve has no process id for forced stop");
    return true;
  });
  t.mock.timers.tick(100);
  t.mock.timers.tick(100);
  await rejected;
  assert.deepEqual(child.killed, ["SIGTERM"]);
});

test("win32 Stop without a stdin pipe or a pid names the missing pid for the tree stop as the timeout's cause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const child = pidlessAfterBoot();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, platform: "win32", stopGraceMs: 100,
    killTree: () => assert.fail("a pidless child cannot be tree-killed") });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  child.pid = undefined;
  const rejected = assert.rejects(handle.stop(), (error: Error) => {
    assert.equal((error.cause as Error).message, "tovu serve has no process id for Windows tree stop");
    return true;
  });
  t.mock.timers.tick(100);
  t.mock.timers.tick(100);
  await rejected;
  assert.deepEqual(child.killed, []);
});

test("forced Stop reports a bounded failure if the child never exits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(process, "kill", () => true);
  const child = fakeChild();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, platform: "linux", stopGraceMs: 100 });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  const listeners = child.listenerCount("exit");
  const rejected = assert.rejects(handle.stop(), /pid 424242.*did not exit within 100ms after forced Stop/);
  t.mock.timers.tick(100);
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(child.listenerCount("exit"), listeners, "the expired exit wait must release its listener");
});

test("failed termination signals cannot resolve Stop without an exit event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const error = new Error("signal refused");
  t.mock.method(process, "kill", () => { throw error; });
  const child = fakeChild();
  child.kill = () => { throw error; };
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, platform: "linux", stopGraceMs: 100 });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  let settled = false;
  const stopped = handle.stop().finally(() => { settled = true; });
  const checked = assert.rejects(stopped, { cause: error });
  await Promise.resolve();
  assert.equal(settled, false, "a thrown SIGTERM must not claim the child exited");
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(settled, false, "a thrown SIGKILL still needs the bounded exit wait");
  t.mock.timers.tick(100);
  await checked;
});

test("stop() is a no-op on a child that has already exited", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;

  child.exitCode = 0;
  await handle.stop();
  assert.deepEqual(child.killed, []);
});

test("startTovuServer's handle reports the child's exit AFTER boot, which is the signal D-06 had none of", async () => {
  // The only exit listener used to be the boot-failure one, a no-op once `settled` is true. Nothing
  // in the process observed a POST-ready exit, so `openSites` kept a dead handle forever and
  // "Start site" handed it straight back.
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;

  const seen: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
  handle.onExit({ listener: (exit) => seen.push(exit) });
  child.emit("exit", 1, null);

  assert.deepEqual(seen, [{ code: 1, signal: null }]);
});

test("startTovuServer's onExit replays an exit that already happened before the listener attached", async () => {
  // The registration window is real: the child can die between `startTovuServer` resolving and the
  // supervisor attaching. A listener that only ever waits for a future event would miss it and the
  // entry would be wedged "running" — exactly the state D-06 is about.
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(),
    siteDir: "/tmp/site",
    port: 3601,
    baseEnv: {},
    mirror: silentMirror(),
    spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;

  child.emit("exit", null, "SIGKILL");
  const seen: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
  let subscribing = true;
  handle.onExit({ listener: (exit) => {
    assert.equal(subscribing, true, "a late subscriber receives synchronous replay");
    seen.push(exit);
  } });
  subscribing = false;

  assert.deepEqual(seen, [{ code: null, signal: "SIGKILL" }]);
});


test("deskfx S1: every desktop launch mints a private owner capability without changing NODE_ENV", () => {
  const baseEnv = { TOVU_DESKTOP_OWNER_SIGNIN: "inherited", TOVU_DESKTOP_OWNER_PID: "old", TOVU_DEV_OWNER_SIGNIN: "0", NODE_ENV: "test" };
  const a = buildServeEnv({ repoRoot: "/repo", siteDir: "/sites/a", baseEnv });
  const b = buildServeEnv({ repoRoot: "/repo", siteDir: "/sites/b", baseEnv });
  assert.match(a.TOVU_DESKTOP_OWNER_SIGNIN!, /^[a-f0-9]{64}$/);
  assert.notEqual(a.TOVU_DESKTOP_OWNER_SIGNIN, b.TOVU_DESKTOP_OWNER_SIGNIN);
  assert.equal(a.TOVU_DESKTOP_OWNER_PID, String(process.pid));
  assert.equal(a.NODE_ENV, "test"); assert.equal(a.TOVU_DEV_OWNER_SIGNIN, "0");
  assert.equal(a.TOVU_HOST, "127.0.0.1"); assert.equal(baseEnv.TOVU_DESKTOP_OWNER_SIGNIN, "inherited");
});


test("native fatal stderr without a newline is redacted in the mirror and boot failure", async () => {
  const child = fakeChild();
  const mirror = silentMirror();
  const started = startTovuServer({ repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601,
    baseEnv: {}, mirror, spawnFn: () => child });
  const secret = ["ghp", "_", "a".repeat(36)].join("");
  const homePath = path.join(os.homedir(), "private/addon.node");
  child.stderr.write(`FATAL ERROR: native load ${secret.slice(0, 5)}`);
  child.stderr.end(`${secret.slice(5)} ${homePath}\n` + "safe detail ".repeat(1000));
  child.exitCode = 1;
  child.emit("exit", 1, "SIGABRT");
  await assert.rejects(started, (error: Error) => {
    assert.match(error.message, /exited.*code 1.*FATAL ERROR/s);
    assert.ok(!error.message.includes(secret));
    assert.ok(!error.message.includes(homePath));
    assert.ok(error.message.length < 2_200);
    return true;
  });
  const output = mirror.stderr.read()?.toString() ?? "";
  assert.match(output, /FATAL ERROR: native load/);
  assert.ok(!output.includes(secret));
  assert.ok(!output.includes(homePath));
  assert.ok(output.length < 4_100);
});

test("buildCliEnv with no baseEnv inherits the shell's own environment", () => {
  const env = buildCliEnv({ siteDir: "/s" });
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(env.TOVU_SITE_DIR, "/s");
});

test("emitBootToken passes --emit-boot-token and returns the token while keeping it out of the mirror", async () => {
  const child = fakeChild();
  const mirror = silentMirror();
  let mirrored = "";
  mirror.stdout.on("data", (chunk) => { mirrored += chunk.toString(); });
  let args: string[] = [];
  // Built at runtime so no secret-shaped literal lives in the fixture.
  const token = ["bt", "0".repeat(8), "f".repeat(8)].join("-");
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror, emitBootToken: true,
    spawnFn: (_command, spawnArgs) => { args = spawnArgs; return child; },
  });
  child.stdout.write(`tovu serve: bootToken=${token}\n`);
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;

  assert.equal(args.at(-1), "--emit-boot-token");
  assert.equal(handle.bootToken, token);
  assert.equal(handle.outputTail!().includes(token), false, "token parsing must never retain the secret");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!mirrored.includes(token), "the boot token must never reach the mirrored terminal output");
  assert.match(mirrored, /tovu serve: dir=/);
  const stopped = handle.stop();
  child.emit("exit", 0, null);
  await stopped;
});

test("output after the boot line is still mirrored and does not disturb the resolved handle", async () => {
  const child = fakeChild();
  const mirror = silentMirror();
  let mirrored = "";
  mirror.stdout.on("data", (chunk) => { mirrored += chunk.toString(); });
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror, spawnFn: () => child,
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  child.stdout.write("tovu serve: dir=/elsewhere port=9999 schemaVersion=1 workspaceId=other\n");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(handle.port, 3601, "a later boot-shaped line must not re-settle the handle");
  assert.match(mirrored, /port=9999/);
  const stopped = handle.stop();
  child.emit("exit", 0, null);
  await stopped;
});

test("runaway startup output fails at the diagnostic limit and stops the child", async () => {
  const child = fakeChild();
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror: silentMirror(),
    spawnFn: () => child, stopGraceMs: 20,
  });
  child.kill = (signal) => { child.killed.push(signal!); queueMicrotask(() => child.emit("exit", null, signal)); return true; };
  child.stdout.write("x".repeat(600_000));
  child.stdout.write("y".repeat(600_000));
  await assert.rejects(started, { message: "tovu serve startup output exceeded the diagnostic limit." });
  assert.deepEqual(child.killed, ["SIGTERM"]);
});

test("an early exit by signal, or with neither code nor signal, is described honestly", async () => {
  for (const [code, signal, expected] of [
    [null, "SIGKILL", /exited \(code SIGKILL\) before reporting a port\. Signal: SIGKILL\./],
    [null, null, /exited \(code none\) before reporting a port\.$/m],
  ] as const) {
    const child = fakeChild();
    // The post-failure cleanup Stop still runs; let it observe the exit so the test does not wait out the grace.
    child.kill = (sent) => { child.killed.push(sent!); queueMicrotask(() => child.emit("exit", null, sent)); return true; };
    const started = startTovuServer({
      repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror: silentMirror(), spawnFn: () => child, stopGraceMs: 20,
    });
    child.emit("exit", code, signal);
    await assert.rejects(started, expected);
  }
});

test("on win32, an EPIPE on the closed stdin pipe during Stop is swallowed, not an unhandled stream error", async () => {
  const child = fakeChild();
  child.stdin = new PassThrough();
  const started = startTovuServer({
    repoRoot: makeTempRepo(), siteDir: "/tmp/site", port: 3601, baseEnv: {}, mirror: silentMirror(),
    spawnFn: () => child, platform: "win32", killTree: () => assert.fail("a graceful exit must not be tree-killed"),
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await started;
  const stopped = handle.stop();
  // The child already exited, so the pipe close races it: the stream reports EPIPE.
  assert.doesNotThrow(() => child.stdin!.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })));
  child.emit("exit", 0, null);
  await stopped;
});

test("with every seam defaulted, a real child is spawned on an allocated port and stopped", { skip: process.platform === "win32", timeout: 10000 }, async () => {
  const repoRoot = makeTempRepo();
  // A stand-in `tovu` CLI that prints serve.ts's boot line for whatever port it was handed.
  fs.writeFileSync(path.join(repoRoot, "dist", "src", "cli", "main.js"), [
    "const port = process.argv[process.argv.indexOf('--port') + 1];",
    "console.log(`tovu serve: dir=${process.argv[3]} port=${port} schemaVersion=1 workspaceId=wfixture`);",
    "setInterval(() => {}, 1000);",
  ].join("\n"));

  const handle = await startTovuServer({ repoRoot, siteDir: "/tmp/site", baseEnv: { PATH: process.env.PATH } });
  try {
    assert.ok(Number.isInteger(handle.port) && handle.port > 0);
    assert.equal(handle.origin, `http://127.0.0.1:${handle.port}`);
    assert.equal(handle.workspaceId, "wfixture");
    assert.equal(handle.bootToken, null);
  } finally {
    await handle.stop();
  }
  await assertPidGone(handle.pid);
});

test("tovu-server.ts imports no package outside apps/desktop dependencies (0.1.26 asar closure: source-mode tsx)", async () => {
  // The asar ships this file as-is; a devDependency literal here fails the staged-closure audit.
  const { default: ts } = await import("typescript");
  const { createTypeScriptImportReader } = await import("@jini-ai/devops/packaging/electron/typescript");
  const file = new URL("./tovu-server.ts", import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies }));
  const packages = createTypeScriptImportReader({ compiler: ts }).imports({ file: file.pathname, source: fs.readFileSync(file, "utf8") })
    .filter(specifier => !specifier.startsWith(".") && !specifier.startsWith("node:"))
    .map(specifier => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/"))
    .filter(name => !declared.has(name));
  assert.deepEqual(packages, []);
});

test("the size flag applies only to serve, preserving init arguments in both modes", () => {
  const root = makeTempRepo({ withTsCli: true });
  for (const cliMode of ["compiled", "source"] as const) {
    const plan = buildCliSpawnPlan({ repoRoot: root, cliMode, cliArgs: ["init", "/tmp/site"] });
    assert.equal(plan.args.includes("--optimize-for-size"), false);
    assert.deepEqual(plan.args.slice(-2), ["init", "/tmp/site"]);
  }
});


test("post-ready output tail is bounded and redacts framed split and exact launch secrets before retaining", async t => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const mirror = silentMirror();
  let launch: NodeJS.ProcessEnv = {};
  const password = 'desktop-password-fixture';
  const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, mirror,
    baseEnv: { TOVU_AGENT_DAEMON_TOKEN: 'opaque-launch-secret' },
    desktopCredential: { username: 'admin', password },
    spawnFn: (_command, _args, options) => { launch = options.env!; return child; },
  });
  child.stdout.write('tovu serve: bootToken=private-boot-token\n' + REAL_BOOT_LINE);
  const handle = await starting;
  assert.equal(launch.TOVU_ADMIN_PASSWORD, undefined);
  child.stderr.write(`unlabelled opaque-launch-`);
  child.stderr.write(`secret ${password}\n`);
  child.stdout.write('tovu serve: bootToken=late-secret\n');
  assert.doesNotMatch(mirror.stderr.read()?.toString() ?? "", /opaque-launch-secret|desktop-password-fixture/, "framed redaction precedes mirroring");
  const retained = handle.outputTail!();
  assert.match(retained, /unlabelled/);
  assert.doesNotMatch(retained, /opaque-launch-secret|private-boot-token|late-secret/);
  assert.equal(retained.includes(password), false);
  for (let i = 0; i < 50; i++) child.stderr.write(`${i} ${'x'.repeat(1000)}\n`);
  assert.ok(handle.outputTail!().length <= 16_384);
  child.stderr.write('native failure without newline');
  child.stderr.end();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(handle.outputTail!(), /native failure without newline/);
  child.exitCode = 1; child.emit('exit', 1, null);
});

test("owned idle stop waits for confirmed sleep exit and never sends a signal", async t => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, mirror: silentMirror(), spawnFn: () => child,
    agentService: { bindServer: () => ({ connected: () => true, applyLocalAccess: async input => input, setIdentity() {}, dispose() {}, stopIfIdle: async () => true }) },
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await starting;
  let settled = false;
  const sleeping = handle.stopIfIdle!().then(value => { settled = true; return value; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.deepEqual(child.killed, []);
  child.exitCode = 89; child.emit('exit', 89, null);
  assert.equal(await sleeping, true);
  assert.deepEqual(child.killed, [], "confirmed idle exit never requests termination");
});


test("idle acceptance without a confirmed exit times out as busy without a kill", async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, stopGraceMs: 100,
    mirror: silentMirror(), spawnFn: () => child,
    agentService: { bindServer: () => ({ connected: () => true, applyLocalAccess: async input => input, setIdentity() {}, dispose() {}, stopIfIdle: async () => true }) },
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await starting;
  const exitListeners = child.listenerCount("exit");
  let accepted = false;
  const sleeping = handle.stopIfIdle!({ rssQuietMs: 300_000 }, { onAccepted: () => { accepted = true; } });
  await Promise.resolve();
  assert.equal(accepted, true, "the lifecycle knows intake is fenced before grace expires");
  t.mock.timers.tick(200);
  assert.equal(await sleeping, false);
  assert.equal(child.listenerCount("exit"), exitListeners);
  assert.deepEqual(child.killed, []);
  child.exitCode = 0; child.emit('exit', 0, null);
});


test("owned idle stop resolves false when the agent binding rejects", async t => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321,
    mirror: silentMirror(), spawnFn: () => child,
    agentService: { bindServer: () => ({ connected: () => true, applyLocalAccess: async input => input, setIdentity() {}, dispose() {}, stopIfIdle: async () => { throw new Error("idle stop rejected"); } }) },
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await starting;
  assert.equal(await handle.stopIfIdle!(), false);
  child.exitCode = 0; child.emit('exit', 0, null);
});

test("owned idle stop without a bound agent service declines and leaves the server running", async t => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, mirror: silentMirror(), spawnFn: () => child });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await starting;
  assert.equal(await handle.stopIfIdle!(), false);
  assert.deepEqual(child.killed, [], "no agent binding means nothing can vouch the site is idle");
  child.exitCode = 0; child.emit('exit', 0, null);
});

test("routines wake: the owned handle sends the private reconcile over the child's ipc channel only while released", async t => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const boot = async (routinesReleaseEnabled?: boolean) => {
    const sent: unknown[] = [];
    const child = Object.assign(fakeChild(), {
      connected: true,
      send: (message: unknown, callback: (error: Error | null) => void) => { sent.push(message); callback(null); return true; },
    });
    const starting = startTovuServer({ repoRoot, siteDir: '/fake/site', port: 4321, mirror: silentMirror(), spawnFn: () => child, routinesReleaseEnabled });
    child.stdout.write(REAL_BOOT_LINE);
    const handle = await starting;
    child.exitCode = 0; child.emit('exit', 0, null);
    return { handle, sent };
  };
  const released = await boot(true);
  released.handle.sendRoutineReconcile!({ reason: "wake" });
  assert.deepEqual(released.sent, [{ type: "routines.reconcile", reason: "wake" }]);
  const dark = await boot();
  assert.equal(dark.handle.sendRoutineReconcile, undefined, "release flag off: production handles gain no wake method");
});

test("an accepted idle stop followed by a normal exit is not mistaken for confirmed sleep", { timeout: 2000 }, async (t) => {
  const repoRoot = makeTempRepo();
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const child = fakeChild();
  const requests: unknown[][] = [];
  const starting = startTovuServer({
    repoRoot, siteDir: '/fake/site', port: 4321, mirror: silentMirror(), spawnFn: () => child,
    agentService: { bindServer: () => ({ connected: () => true, applyLocalAccess: async input => input,
      setIdentity() {},
      dispose() {},
      stopIfIdle: async (...args) => { requests.push(args); return true; },
    }) },
  });
  child.stdout.write(REAL_BOOT_LINE);
  const handle = await starting;
  const sleeping = handle.stopIfIdle!();
  await Promise.resolve();
  child.exitCode = 0;
  child.emit('exit', 0, null);
  assert.equal(await sleeping, false);
  assert.deepEqual(requests, [[{}, {}]]);
  assert.deepEqual(child.killed, []);
});
