import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { createProgram } from "../../program.js";
import { claimSiteRunning, readSiteRunning } from "#src/platform/site-dir/site-running";

/**
 * @file Every `tovu` subcommand's action forwards its parsed arguments to its command module. Each
 * case parses real argv through `createProgram()` and stops at the command's own first refusal (or
 * its stdout result), so the wiring is proven without booting a server or touching a real site.
 */

const root = mkdtempSync(path.join(tmpdir(), "tovu-program-actions-"));
after(() => rmSync(root, { recursive: true, force: true }));
const missing = path.join(root, "missing");

async function parse(argv: string[]): Promise<void> {
  await createProgram().parseAsync(argv, { from: "user" });
}

/** Captures stdout and returns the one chunk the command wrote that starts with `prefix`. */
async function captureStdout(t: import("node:test").TestContext, run: () => Promise<void>, prefix = "{"): Promise<string> {
  const written: string[] = [];
  t.mock.method(process.stdout, "write", (chunk: string) => { written.push(String(chunk)); return true; });
  try { await run(); } finally { t.mock.restoreAll(); }
  const matches = written.filter((chunk) => chunk.startsWith(prefix));
  assert.equal(matches.length, 1, `exactly one stdout chunk starts with ${prefix}`);
  return matches[0]!;
}

test("import forwards --server/--workspace and refuses a non-origin before reading stdin", async () => {
  await assert.rejects(parse(["import", "--server", "not a url", "--workspace", "ws"]), { name: "ValidationError", message: "import: --server must be an admin server origin." });
});

test("content export forwards connection/output flags and validates the origin before stdin", async () => {
  await assert.rejects(parse(["content", "export", "--server", "invalid", "--workspace", "ws", "--out", path.join(root, "content")]),
    { name: "ValidationError", message: "content export: --server must be an admin server origin." });
});

test("content import-plan forwards connection/folder flags and validates the origin before stdin", async () => {
  await assert.rejects(parse(["content", "import-plan", "--server", "invalid", "--workspace", "ws", "--from", missing]),
    { name: "ValidationError", message: "content import-plan: --server must be an admin server origin." });
});

test("init forwards --storage to the storage parser", async () => {
  await assert.rejects(parse(["init", path.join(root, "new-site"), "--storage", "floppy"]), { name: "ValidationError" });
});

test("init forwards --create-input-stdin and refuses a conflicting password before creating the site", async () => {
  const dir = path.join(root, "conflicting-credentials");
  await assert.rejects(parse(["init", dir, "--create-input-stdin", "--admin-password", "fixture-password"]), {
    name: "ValidationError", message: "init: --create-input-stdin cannot be combined with --admin-password or --agent-plugin-tokens-stdin",
  });
  assert.equal(existsSync(dir), false);
});

test("init forwards --agent-plugin-tokens-stdin and refuses sharing stdin with a Postgres secret", async () => {
  const dir = path.join(root, "conflicting-postgres-stdin");
  await assert.rejects(parse(["init", dir, "--storage", "postgres", "--agent-plugin-tokens-stdin"]), {
    name: "ValidationError", message: "init: --agent-plugin-tokens-stdin cannot share stdin with a Postgres connection string; use --storage-env",
  });
  assert.equal(existsSync(dir), false);
});

test("storage move forwards --to and refuses a non-postgres target", async () => {
  await assert.rejects(parse(["storage", "move", missing, "--to", "sqlite"]), { name: "ValidationError", message: /--to must be postgres/ });
});

test("storage clean forwards its refusal exit code and lets --dry-run override --apply", async t => {
  const dir = path.join(root, "busy-site");
  mkdirSync(dir);
  const lease = claimSiteRunning({ dir, app: "Web", purpose: "maintenance" }, { log: () => {} });
  const previousExitCode = process.exitCode;
  t.after(() => { lease.release(); process.exitCode = previousExitCode; });
  const before = readSiteRunning({ dir });
  const out = await captureStdout(t, () => parse(["storage", "clean", dir, "--apply", "--dry-run", "--json"]));
  assert.deepEqual(JSON.parse(out), { exitCode: 3, status: "busy", dryRun: true, policies: [],
    message: "This website's storage is already being cleaned; try again when that finishes." });
  assert.equal(process.exitCode, 3);
  assert.deepEqual(readSiteRunning({ dir }), before);
});

test("reset-owner dispatches the directory and keeps its private password out of the failure", async t => {
  const previousPassword = process.env.TOVU_ADMIN_RESET_PASSWORD;
  const previousUsername = process.env.TOVU_ADMIN_RESET_USERNAME;
  t.after(() => {
    if (previousPassword === undefined) delete process.env.TOVU_ADMIN_RESET_PASSWORD;
    else process.env.TOVU_ADMIN_RESET_PASSWORD = previousPassword;
    if (previousUsername === undefined) delete process.env.TOVU_ADMIN_RESET_USERNAME;
    else process.env.TOVU_ADMIN_RESET_USERNAME = previousUsername;
  });
  process.env.TOVU_ADMIN_RESET_PASSWORD = "fixture-owner-password-1937";
  delete process.env.TOVU_ADMIN_RESET_USERNAME;
  await assert.rejects(parse(["reset-owner", missing]), (error: unknown) => {
    assert.equal(error instanceof Error, true);
    assert.match((error as Error).message, /^The owner password could not be reset\. Check the site directory, owner username and database access, then retry\. Details: cli-owner-reset\n/);
    assert.doesNotMatch((error as Error).message, /fixture-owner-password-1937/);
    return true;
  });
});

test("plugin integrity forwards the package folder", async () => {
  await assert.rejects(parse(["plugin", "integrity", missing]));
});

test("plugin install forwards --site and opens that site first", async () => {
  await assert.rejects(parse(["plugin", "install", missing, "--site", missing, "--yes"]));
});

test("adopt forwards the folder and refuses one that does not exist", async () => {
  await assert.rejects(parse(["adopt", missing, "--dry-run"]));
});

test("export forwards the folder and refuses a missing site", async () => {
  await assert.rejects(parse(["export", missing, "--out", path.join(root, "out")]));
});

test("sites move-home forwards the folder and refuses one outside the former default home", async () => {
  await assert.rejects(parse(["sites", "move-home", missing]));
});

test("site rename rejects path traversal before touching the sites home", async () => {
  await assert.rejects(parse(["site", "rename", "../outside", "new-site"]), { name: "LocalSiteError", message: "VALIDATION_ERROR" });
});

test("site rename requires both folder names", async () => {
  await assert.rejects(parse(["site", "rename", "old-site"]), { code: "commander.missingArgument" });
});

test("sites move-home also accepts --projects-path and still refuses a folder outside the former default home", async () => {
  await assert.rejects(parse(["sites", "move-home", missing, "--projects-path", path.join(root, "projects.json")]));
});

test("theme validate forwards --profile", async () => {
  await assert.rejects(parse(["theme", "validate", missing, "--profile", "strict"]), { name: "ValidationError", message: /--profile must be one of/ });
});

test("theme normalize-build forwards --primary-stylesheet", async () => {
  await assert.rejects(parse(["theme", "normalize-build", missing]), { name: "ValidationError", message: /--primary-stylesheet is required/ });
});

test("theme migrate forwards the folder to the migrator, which refuses one with no theme.json", async () => {
  await assert.rejects(parse(["theme", "migrate", missing, "--json", "--dry-run"]), { code: "ENOENT" });
});

test("theme generate-index forwards the folder and --json, skipping a folder that is not a theme", async (t) => {
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  const out = await captureStdout(t, () => parse(["theme", "generate-index", missing, "--json"]), "{\n");
  assert.equal((JSON.parse(out) as { status: string }).status, "skipped");
  assert.equal(process.exitCode, 1);
});

test("theme sync-originals forwards --json", async (t) => {
  const out = await captureStdout(t, () => parse(["theme", "sync-originals", root, "--json"]), "{\n");
  assert.deepEqual(JSON.parse(out), { themes: [] });
});

test("deploy config forwards --target", async () => {
  await assert.rejects(parse(["deploy", "config", "--target", "heroku"]), { name: "ValidationError", message: /\(got "heroku"\)$/ });
});

test("agent-plugins token-sign-in prints the sign-in list", async (t) => {
  const out = await captureStdout(t, () => parse(["agent-plugins", "token-sign-in", "--json"]), '{"plugins"');
  assert.ok(Array.isArray((JSON.parse(out) as { plugins: unknown }).plugins));
});

test("introspect forwards --format over the live command tree", async (t) => {
  const out = await captureStdout(t, () => parse(["introspect", "--format", "commander"]), "{\n");
  const manifest = JSON.parse(out) as { commands: Array<{ name: string }> };
  assert.ok(manifest.commands.some((command) => command.name === "init"), "the live tree's init command is described");
});

test("commander's own error output is suppressed; an unknown option surfaces only as a thrown CommanderError", async (t) => {
  const written: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string) => { written.push(String(chunk)); return true; });
  try {
    await assert.rejects(parse(["introspect", "--no-such-flag"]), { code: "commander.unknownOption" });
  } finally { t.mock.restoreAll(); }
  assert.deepEqual(written.filter((chunk) => chunk.includes("no-such-flag")), []);
});
