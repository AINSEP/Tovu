import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { cliLaunchArgs } from "../helpers/cli-launch-args.js";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

/**
 * @file SPEC-003 (added 2026-07-29, `CLI_INTROSPECT`) — TDD certification, integration
 * (process-spawn) tier. Traces: REQ-08/REQ-09, api.spec.md's `CLI_INTROSPECT` contract.
 *
 * Invocation mirrors `init-command.integration.test.ts`'s convention: spawns through `tsx`'s
 * dev-mode transform directly, no prior `npm run build` required.
 */

/** See `export-command.integration.test.ts`'s identical constant for why this exists and why one
 * shared directory for the whole file is safe. */
const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-introspect-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [...cliLaunchArgs(), ...args], {
    encoding: "utf8",
    env: childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("tovu introspect: exits 0 and prints valid JSON describing init/serve/export — matches the live CLI, not a hand-maintained doc", () => {
  const result = runCli(["introspect"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);

  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.name, "tovu");
  const names = manifest.commands.map((c: { name: string }) => c.name);
  assert.deepEqual(
    names,
    // "theme generate-index" (`cli/commands/theme/generate-index.ts`) and "theme normalize-build"
    // (`cli/commands/theme/normalize-build.ts`) are real, registered subcommands (`cli/program.ts`),
    // each with their own integration test file -- added to `program.ts` after this list was
    // originally written and never reflected here. "deploy config" (`cli/commands/deploy-config.ts`)
    // is the same story, added later still.
    // "adopt" (`cli/commands/adopt.ts`) joined 2026-09-06, registered next to `init` in
    // `program.ts` — the two complementary ways a directory becomes servable.
    // "storage move" (`cli/commands/storage-move.ts`, R1g) is registered right after `init`;
    // "storage report" (`cli/commands/storage-report.ts`, P11 ST-16) is its sibling, registered just before it;
    // "storage clean" and "storage capabilities" (`cli/commands/storage-maintenance.ts`, P11 ST-16) follow "storage move".
    // "theme sync-originals" (`cli/commands/theme/sync-originals.ts`) after `theme generate-index`.
    // "import" was registered first by 9412f4e8e; both formats must expose that capability.
    // "import-local" (`cli/commands/import-local.ts`) is registered right after it in `program.ts`.
    // "owner-store status|list|put|import" (980a5fcbc, 788ba37b8; secrets only on stdin) and
    // "site rename" (9e6fca547) are registered ahead of it.
    // Owner recovery also registers delete/disconnect and reset-owner; keep both inventories exact.
    // The local failure lookup is a real command with the same discovery path as the site commands.
    ["owner-store status", "owner-store list", "owner-store put", "owner-store delete", "owner-store import", "owner-store disconnect", "reset-owner", "site rename", "import", "import-local", "sites move-home", "plugin install", "plugin integrity", "hooks list", "permissions list", "init", "agent-plugins token-sign-in", "storage report", "storage move", "storage clean", "storage capabilities", "adopt", "failure-record", "serve", "export", "theme validate", "theme migrate", "theme generate-index", "theme sync-originals", "theme normalize-build", "deploy config"],
    "introspect must list the real registered commands (nested subcommands flattened to their full invocation path), and exclude itself/help"
  );

  const serve = manifest.commands.find((c: { name: string }) => c.name === "serve");
  const flags = serve.options.map((o: { flags: string }) => o.flags);
  assert.ok(flags.some((f: string) => f.startsWith("--workspace")), "must reflect the real --workspace flag, not a stale copy");
});

test("tovu introspect --format mcp: exits 0 and prints valid MCP tool definitions", () => {
  const result = runCli(["introspect", "--format", "mcp"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);

  const tools = JSON.parse(result.stdout);
  assert.ok(Array.isArray(tools), 'the tools list is an array');
  const names = tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names, [
    "tovu_owner-store_status",
    "tovu_owner-store_list",
    "tovu_owner-store_put",
    "tovu_owner-store_delete",
    "tovu_owner-store_import",
    "tovu_owner-store_disconnect",
    "tovu_reset-owner",
    "tovu_site_rename",
    "tovu_import",
    "tovu_import-local",
    "tovu_sites_move-home",
    "tovu_plugin_install",
    "tovu_plugin_integrity",
    ...["hooks_list", "permissions_list"].map(name => `${names[0].split("_")[0]}_${name}`),
    "tovu_init",
    "tovu_agent-plugins_token-sign-in",
    "tovu_storage_report",
    "tovu_storage_move",
    "tovu_storage_clean",
    "tovu_storage_capabilities",
    "tovu_adopt",
    "tovu_failure-record",
    "tovu_serve",
    "tovu_export",
    "tovu_theme_validate",
    "tovu_theme_migrate",
    "tovu_theme_generate-index",
    "tovu_theme_sync-originals",
    "tovu_theme_normalize-build",
    "tovu_deploy_config",
  ]);

  const serveTool = tools.find((t: { name: string }) => t.name === "tovu_serve");
  assert.equal(serveTool.inputSchema.type, "object");
  assert.ok(serveTool.inputSchema.required.includes("dir"), 'the serve tool requires dir');
  assert.ok("workspace" in serveTool.inputSchema.properties, 'the serve tool accepts a workspace');
});

test("tovu introspect --format <bad>: rejected as VALIDATION (exit 2), not a silent fallback", () => {
  const result = runCli(["introspect", "--format", "yaml"]);
  assert.equal(result.status, 2, `stderr: ${result.stderr}`);
  assert.match(result.stderr, /^tovu: VALIDATION:/m);
});

test("hooks list reports the public hook's owner and callable signature", () => {
  const result = runCli(["hooks", "list"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  const hooks = JSON.parse(result.stdout) as Array<{ name: string; owner: string; signature: string }>;
  const hook = hooks.find(({ name }) => name === "content.entry.beforeSave");
  assert.ok(hook, 'the hook is listed');
  assert.equal(hook.owner, "content");
  assert.match(hook.signature, /Readonly<ContentEntryDraft>.*HookContext.*ExtPatch/);
});

test("permissions list includes shared and host permissions with their registered descriptions", () => {
  const result = runCli(["permissions", "list"]);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  const permissions = JSON.parse(result.stdout) as Array<{ id: string; owner: string; description: string }>;
  for (const id of ["content.read", "admin.assistant.use"]) {
    const permission = permissions.find(row => row.id === id);
    assert.ok(permission, id);
    assert.ok(permission.owner, id);
    assert.ok(permission.description, id);
  }
  assert.equal(new Set(permissions.map(({ id }) => id)).size, permissions.length);
});
