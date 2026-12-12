import assert from "node:assert/strict";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";
import { withHostInputExample } from "../tool-registrations.js";

/**
 * @file Tovu's hostInputExamples map only covers tools whose Jini descriptor still lacks an
 * inputExample. Jini 0.7.12+ authors these ids itself, so the map must not carry them.
 */

const bare = (id: string): ToolRegistration => ({
  descriptor: { id, readOnly: false, inputSchema: { type: "object" } },
  policy: { authorize: () => "allow" },
  handler: async () => "ok",
});

const JINI_AUTHORED = [
  "assistant_chat_read", "consent_publish_settings", "consent_update_settings", "database_transfer_run",
  "email_template_create", "email_template_edit", "email_template_get", "search_set_provider",
  "webhooks_create_subscription", "webhooks_update_subscription", "webhooks_get_deliveries",
  "webhooks_pause_subscription", "webhooks_delete_subscription",
];

test("the host map carries no example for a tool Jini already authors", () => {
  for (const id of JINI_AUTHORED) assert.equal(withHostInputExample({ registration: bare(id) }).descriptor.inputExample, undefined, id);
});

test("the host map leaves site_guide to its own catalog", () => {
  assert.equal(withHostInputExample({ registration: bare("site_guide") }).descriptor.inputExample, undefined, "site_guide");
});

test("the host map still fills a tool Jini has no example for, and never overrides an authored one", () => {
  assert.deepEqual(withHostInputExample({ registration: bare("backup_plan_restore") }).descriptor.inputExample, { restorePointId: "pre-launch-backup" });
  const authored = { ...bare("backup_plan_restore"), descriptor: { ...bare("backup_plan_restore").descriptor, inputExample: { restorePointId: "x" } } };
  assert.deepEqual(withHostInputExample({ registration: authored }).descriptor.inputExample, { restorePointId: "x" });
});
