/**
 * @file Coverage for `bin/tovu-desktop.mjs` — the `add-site` command.
 *
 * Driven through `runTovuDesktopCli` with injected `io`, so the exit code and the exact operator-
 * facing output are both assertable without spawning a process or capturing the real stdout.
 *
 * The load-bearing assertions: a refusal EXITS NON-ZERO (a script that pipes this needs to be able
 * to tell), a refusal writes nothing, and an unquoted multi-word path is refused rather than
 * silently adding only its first word.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { EXIT_OK, EXIT_REFUSED, EXIT_USAGE, parseArgv, runTovuDesktopCli } from "../bin/tovu-desktop.ts";
import { SITE_ORIGIN, sitesFilePath, readTrackedSites, untrackSite } from "./tracked-sites.ts";
import { randomUUID } from "node:crypto";
import { sitePartition } from "./desktop-auth.ts";
import { desktopJsonFile } from "./durable-json-file.ts";
import { bindDesktopRetirement } from "./site-retirement.ts";
import { createSitesWorkspace } from "./shared-sites.ts";

test("add-site uses the selected profile registry when separating a copied folder", t => {
  const userDataDir = tempDir();
  const original = siteFixture("profile-cli-original");
  const copy = path.join(userDataDir, "copy");
  t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
  t.after(() => fs.rmSync(path.dirname(original), { recursive: true, force: true }));
  fs.cpSync(original, copy, { recursive: true });
  const workspace = createSitesWorkspace({}, { appDataDir: userDataDir });
  const oldId = "id-profile-cli-original";
  workspace.registry({}).merge({ entries: [{ id: oldId, path: original, name: "Original", createdBy: "Desktop", lastOpened: null }] });
  assert.equal(runTovuDesktopCli({ argv: ["add-site", copy, "--user-data-dir", userDataDir], io: capture().io }), EXIT_OK);
  assert.notEqual(JSON.parse(fs.readFileSync(path.join(copy, ".site-meta.json"), "utf8")).siteId, oldId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(original, ".site-meta.json"), "utf8")).siteId, oldId);
});

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tovu-desktop-cli-"));
}

function siteFixture(name = "site"): string {
  const dir = path.join(tempDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: `id-${name}` }));
  return dir;
}

/** Collect stdout and stderr separately — which stream a message went to is part of the contract. */
function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: ({ text }: { text: string }) => out.push(text), err: ({ text }: { text: string }) => err.push(text) },
    stdout: () => out.join(""),
    stderr: () => err.join("")
  };
}

test("add-site adds a real site and reports the path it recorded", () => {
  const userDataDir = tempDir();
  const siteDir = siteFixture();
  const io = capture();

  const code = runTovuDesktopCli({ argv: ["add-site", siteDir, "--user-data-dir", userDataDir], io: io.io });

  assert.equal(code, EXIT_OK);
  assert.match(io.stdout(), /Added: /);
  assert.ok(io.stdout().includes(siteDir));
  // Stated in the output because the promise is load-bearing and people do not read source.
  assert.match(io.stdout(), /not moved, copied, or changed/);
  assert.equal(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) })[0]!.origin, SITE_ORIGIN.adopted); // just written by the add-site call above, so a row for this dir always exists
  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }).map(({ siteDir, origin }) => ({ siteDir, origin })),
    [{ siteDir: path.resolve(siteDir), origin: SITE_ORIGIN.adopted }]);
});

// Owner rule (a): a website the owner deleted and then adds back by path must keep the sign-in it
// makes from now on. A pending retirement record left by the erase would otherwise let the next-start
// pass remove the re-added website's partition, so the CLI invalidates it before publishing the row.
test("T-2a.14 add-site CLI invalidates the retirement for that path", () => {
  const userDataDir = fs.realpathSync(tempDir());
  fs.mkdirSync(path.join(userDataDir, "Partitions"), { recursive: true });
  const profile = bindDesktopRetirement({ userDataDir, sessionDataDir: userDataDir, eraseVersion: "9.9.9", partitionFor: sitePartition,
    fs, clock: Date, id: randomUUID, durableJsonFor: desktopJsonFile });
  const readded = fs.realpathSync(siteFixture("readded")), other = fs.realpathSync(siteFixture("other"));
  for (const [siteDir, siteId] of [[readded, "id-readded"], [other, "id-other"]] as const) {
    const candidate = profile.port.capture({ siteDir, siteId });
    assert.ok(candidate, "fixture: a real site folder yields an erase candidate");
    profile.port.append({ candidate });
  }

  assert.equal(runTovuDesktopCli({ argv: ["add-site", readded, "--user-data-dir", userDataDir], io: capture().io }), EXIT_OK);

  const read = profile.ledger.readStrict({});
  assert.equal(read.state, "ok");
  const states = read.state === "ok" ? Object.fromEntries(read.records.map((r) => ["subjectDir" in r ? r.subjectDir : r.partition, [r.state, r.lastReason ?? null]])) : {};
  assert.deepEqual(states, { [readded]: ["invalidated", "tracked-again"], [other]: ["pending", null] });
});

test("add-site ALWAYS announces which app-data directory it used", () => {
  const userDataDir = tempDir();
  const io = capture();

  runTovuDesktopCli({ argv: ["add-site", siteFixture(), "--user-data-dir", userDataDir], io: io.io });

  // The mitigation for this CLI's one structural risk: `resolveDesktopUserDataDir` mirrors
  // Electron's convention instead of asking it, so a drift would show up as a row written where the
  // app never looks. Printing the directory on every run — not just on failure — is what makes that
  // visible instead of silent.
  assert.match(io.stdout(), new RegExp(`Using app data: ${userDataDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

test('the real CLI entry propagates success, refusal, and usage exit codes', () => {
  const entry = fileURLToPath(new URL('../bin/tovu-desktop.ts', import.meta.url));
  const userDataDir = tempDir();
  for (const args of [ ['--help'], ['add-site', tempDir(), '--user-data-dir', userDataDir], ['add-site'] ]) {
    const expected = runTovuDesktopCli({ argv: args, io: capture().io });
    // Plain node, as the entry's `#!/usr/bin/env node` runs it. A tsx child also wrote its
    // esbuild-transformed image into the coverage run under the source paths, at the wrong lines.
    // Allow slow cold starts under full-suite CPU load; this asserts exit codes, not startup speed.
    const child = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(child.error, undefined);
    assert.equal(child.status, expected, child.stderr);
  }
});

test("with no --user-data-dir the real CLI uses the env override and says plainly when that directory is new", () => {
  const entry = fileURLToPath(new URL('../bin/tovu-desktop.ts', import.meta.url));
  const userDataDir = path.join(tempDir(), "not-created-yet");
  const siteDir = siteFixture();

  const child = spawnSync(process.execPath, [entry, "add-site", siteDir], {
    encoding: "utf8", timeout: 30_000, env: { ...process.env, TOVU_DESKTOP_USER_DATA_DIR: `  ${userDataDir}  ` },
  });

  assert.equal(child.status, EXIT_OK, child.stderr);
  assert.ok(child.stdout.includes(`Using app data: ${userDataDir}\n`));
  assert.match(child.stdout, /this directory does not exist yet — it will be created/);
  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }).map((row) => row.siteDir), [path.resolve(siteDir)]);
});

test("a filesystem failure while recording is thrown as itself, never dressed up as a refusal", () => {
  const notADirectory = path.join(tempDir(), "file");
  fs.writeFileSync(notADirectory, "x");
  const io = capture();

  assert.throws(() => runTovuDesktopCli({ argv: ["add-site", siteFixture(), "--user-data-dir", notADirectory], io: io.io }),
    (error: NodeJS.ErrnoException) => /^(ENOTDIR|EEXIST)$/.test(error.code ?? ""));
  assert.equal(io.stderr(), "");
});

test("add-site EXITS NON-ZERO and writes nothing when the folder is not a site", () => {
  const userDataDir = tempDir();
  const empty = path.join(tempDir(), "fresh");
  fs.mkdirSync(empty);
  const io = capture();

  const code = runTovuDesktopCli({ argv: ["add-site", empty, "--user-data-dir", userDataDir], io: io.io });

  // A script piping this must be able to tell. Asserted as the specific refusal code, not merely
  // `!== 0`, so a usage bug cannot masquerade as a refusal.
  assert.equal(code, EXIT_REFUSED);
  assert.match(io.stderr(), /no Tovu site here to add/);
  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }), []);
  // And nothing was initialized in the operator's folder.
  assert.deepEqual(fs.readdirSync(empty), []);
});

test("add-site refuses an incomplete and an occupied folder with their own reasons", () => {
  const userDataDir = tempDir();
  const incomplete = path.join(tempDir(), "half");
  fs.mkdirSync(incomplete);
  fs.writeFileSync(path.join(incomplete, ".site-meta.json"), "{}");
  const occupied = path.join(tempDir(), "docs");
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "a.txt"), "x");

  const first = capture();
  assert.equal(runTovuDesktopCli({ argv: ["add-site", incomplete, "--user-data-dir", userDataDir], io: first.io }), EXIT_REFUSED);
  assert.match(first.stderr(), /half-initialized or damaged/);

  const second = capture();
  assert.equal(runTovuDesktopCli({ argv: ["add-site", occupied, "--user-data-dir", userDataDir], io: second.io }), EXIT_REFUSED);
  assert.match(second.stderr(), /folder of unrelated files/);
  assert.match(second.stderr(), /subfolder/);

  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }), []);
});

test("add-site with no path is a USAGE error, distinct from a refusal", () => {
  const io = capture();

  const code = runTovuDesktopCli({ argv: ["add-site"], io: io.io });

  assert.equal(code, EXIT_USAGE);
  assert.match(io.stderr(), /needs the path to a site folder/);
  assert.match(io.stderr(), /Usage:/);
});

test("add-site REFUSES several paths rather than silently adding only the first", () => {
  const userDataDir = tempDir();
  const io = capture();

  // What an unquoted path containing spaces looks like by the time it reaches argv. Adding the
  // first word would point the app at a folder the operator never named.
  const code = runTovuDesktopCli({ argv: ["add-site", "/Users/la/My", "Site", "Folder", "--user-data-dir", userDataDir], io: io.io });

  assert.equal(code, EXIT_USAGE);
  assert.match(io.stderr(), /takes one path, but got 3/);
  assert.match(io.stderr(), /quote it/);
  assert.deepEqual(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }), []);
});

test("add-site is idempotent and says so on the second run", () => {
  const userDataDir = tempDir();
  const siteDir = siteFixture();
  runTovuDesktopCli({ argv: ["add-site", siteDir, "--user-data-dir", userDataDir], io: capture().io });
  const io = capture();

  const code = runTovuDesktopCli({ argv: ["add-site", siteDir, "--user-data-dir", userDataDir], io: io.io });

  assert.equal(code, EXIT_OK);
  assert.match(io.stdout(), /Already in your websites/);
  assert.equal(readTrackedSites({ projectsPath: sitesFilePath({ userDataDir }) }).length, 1);
});

test("add-site tells the operator when it is restoring a website they removed", () => {
  const userDataDir = tempDir();
  const siteDir = siteFixture();
  runTovuDesktopCli({ argv: ["add-site", siteDir, "--user-data-dir", userDataDir], io: capture().io });
  // The operator removing it in the app writes a tombstone; naming the folder again clears it.
  untrackSite({ projectsPath: sitesFilePath({ userDataDir }), siteDir });
  const io = capture();

  runTovuDesktopCli({ argv: ["add-site", siteDir, "--user-data-dir", userDataDir], io: io.io });

  assert.match(io.stdout(), /You had removed this website before/);
});

test("--help exits zero, a bare invocation exits with a usage code", () => {
  const help = capture();
  assert.equal(runTovuDesktopCli({ argv: ["--help"], io: help.io }), EXIT_OK);
  assert.match(help.stdout(), /tovu-desktop add-site/);

  // Different codes on purpose: `--help` is what the operator asked for, an empty argv is a mistake.
  assert.equal(runTovuDesktopCli({ argv: [], io: capture().io }), EXIT_USAGE);
});

test("an unknown command names itself and shows usage", () => {
  const io = capture();

  const code = runTovuDesktopCli({ argv: ["remove-site", "/x"], io: io.io });

  assert.equal(code, EXIT_USAGE);
  assert.match(io.stderr(), /Unknown command 'remove-site'/);
});

test("parseArgv lifts --user-data-dir out from anywhere in argv", () => {
  assert.deepEqual(parseArgv({ argv: ["add-site", "/a", "--user-data-dir", "/d"] }), { positional: ["add-site", "/a"], userDataDir: "/d" });
  assert.deepEqual(parseArgv({ argv: ["--user-data-dir", "/d", "add-site", "/a"] }), { positional: ["add-site", "/a"], userDataDir: "/d" });
  assert.deepEqual(parseArgv({ argv: ["add-site", "/a"] }), { positional: ["add-site", "/a"], userDataDir: undefined });
});
