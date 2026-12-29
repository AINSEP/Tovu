import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * @file `agent-plugin-activation.ts` used to call `resolveAgentPluginLayout()` with no argument, so
 * the layout read `siteDir` off `undefined` and every invocation exited 1 (found 2026-12-09 when CI
 * started type-checking development scripts). The fix resolves the site directory from the process
 * environment before building the layout.
 *
 * The CLI's `main()` is top-level (`await main()`), so a child process is the only way to invoke it
 * without inheriting this runner's argv. `TOVU_SITE_DIR` points at a throwaway folder: resolving it
 * is pure path logic, so no site is booted, migrated or written. `list` on an empty workspace must
 * report the empty list and exit 0 instead of crashing on the missing site directory.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join("development", "scripts", "agent-plugin-activation.ts");
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

test("agent-plugin-activation: list resolves the site directory and reports an empty workspace", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-plugin-activation-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const env = { ...process.env, TOVU_SITE_DIR: path.join(scratch, "site") };
  // A relative override is a deliberate hard error in resolveAgentPluginLayout; drop any inherited
  // value so this test exercises only the site-directory resolution it is about.
  delete env.TOVU_AGENT_PLUGINS_DIR;

  const output = execFileSync("node", ["--import", "tsx", SCRIPT, "list", "--workspace", WORKSPACE_ID], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env,
  });

  assert.ok(output.includes(`No Agent Plugins are installed for workspace ${WORKSPACE_ID}.`), output);
});
