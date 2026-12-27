import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { recoveryAgentToolCatalog } from "../../tool-copy.js";

/** Pins the model-facing recovery catalog byte-for-byte, so moving or re-binding it cannot drift the wording.
 * Re-pinned for 397d6b29 (Jini 0.7.38 rewrote @jini-ai/db's recovery copy into the sectioned template;
 * the host's backup guidance is unchanged and restore still states the chat confirmation). */
const PINNED_SHA256 = "5378d4a0c5a7de82365ed7103936bc5295f46eca20c58d722dd88f340c6bad37";

const EXPECTED = [
  ["backup_list_restore_points", "backup.read", "none"],
  ["backup_get_capabilities", "backup.read", "none"],
  ["backup_plan_restore", "backup.read", "none"],
  ["backup_execute_restore", "backup.restore", "mutates-durable-state"],
  ["backup_create_restore_point", "backup.create", "mutates-durable-state"],
  ["recovery_get_status", "backup.read", "none"],
  ["recovery_resolve_deep_link", "backup.read", "none"],
] as const;

test("recovery catalog: ids, permissions, side effects and order are pinned", () => {
  assert.deepEqual(recoveryAgentToolCatalog.map((t) => [t.name, t.authorization.permission, t.sideEffects]), EXPECTED.map((row) => [...row]));
});

test("recovery catalog: backup guidance names the host's backup tools, export path and restore-point read tools", () => {
  const capabilities = recoveryAgentToolCatalog.find((t) => t.name === "backup_get_capabilities");
  assert.equal(
    capabilities?.description,
    "Check which restore-point mechanism is available for this site.\nUse when: You want to find out whether restore-point captures are available and whether they require cost acknowledgment. For private full-site repository backups, call source_control_get_capabilities to discover installed hosts (including disabled ones), then site_backup_plan → site_backup_push. Portable .tovu.zip exports are available under Admin → Sites → Export. Rendered static output commits are a separate publishing workflow.\nDon't use when: You want to find existing backups or investigate a recovery warning. Use backup_list_restore_points or recovery_get_status.\nArguments: No arguments.\nReturns: costClass and kind, plus any host-provided capability guidance.\nSide effects: Reads backup capabilities.\nFails when: ToolInputError for unexpected arguments and ForbiddenError without backup.read.",
  );
  const plan = recoveryAgentToolCatalog.find((t) => t.name === "backup_plan_restore");
  const schema = plan?.inputSchema as { properties: { restorePointId: { description: string } } } | undefined;
  assert.equal(schema?.properties.restorePointId.description, "A restore point id, as returned by content_read.backup_restore_point or content_read.database_restore_point.");
});

test("recovery catalog: byte-identical to the pinned output", () => {
  const digest = createHash("sha256").update(JSON.stringify(recoveryAgentToolCatalog)).digest("hex");
  assert.equal(digest, PINNED_SHA256);
});
