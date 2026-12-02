import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSISTANT_PERMANENT_DELETES_KEY, ASSISTANT_PERMANENT_DELETES_NAMESPACE,
  ASSISTANT_PERMANENT_DELETES_WRITE_REASON, DEFAULT_PERMANENT_DELETES_POLICY,
  PERMANENT_DELETE_DANGERS, PERMANENT_DELETE_GUIDANCE, PERMANENT_DELETE_TOOLS,
} from "../assistant-permanent-deletes-policy.js";

test("chat permanent deletion defaults to disabled with no grants and keeps its owner-only setting address", () => {
  assert.deepEqual(DEFAULT_PERMANENT_DELETES_POLICY, { enabled: false, allowedToolIds: [] });
  assert.equal(ASSISTANT_PERMANENT_DELETES_NAMESPACE, "core.assistant-permanent-deletes");
  assert.equal(ASSISTANT_PERMANENT_DELETES_KEY, "policy");
  assert.equal(ASSISTANT_PERMANENT_DELETES_WRITE_REASON,
    "Only the owner can change permanent delete access through the Admin AI Assistant danger confirmation.");
});

test("the permanent-delete catalog pairs each opt-in operation with its actual human destination", () => {
  assert.deepEqual(PERMANENT_DELETE_TOOLS, [
    { id: "trash_empty", group: "Content purges", label: "Delete every item in Trash forever", adminPath: "/admin/trash" },
    { id: "trash_purge_item", group: "Content purges", label: "Delete one item in Trash forever", adminPath: "/admin/trash" },
    { id: "media_purge_asset", group: "Content purges", label: "Delete a trashed media file forever", adminPath: "/admin/trash" },
    { id: "comments_purge_comment", group: "Content purges", label: "Delete a comment forever", adminPath: "/admin/trash" },
    { id: "identity_user_delete", group: "Content purges", label: "Delete a trashed user account forever", adminPath: "/admin/trash" },
    { id: "deployment_ops_unset_secret", group: "Settings deletes", label: "Remove a deployment environment secret", adminPath: null },
    { id: "external_mcp_delete", group: "Settings deletes", label: "Delete an external MCP connection and its authentication", adminPath: "/admin/addons/integrations?tab=external-mcp" },
    { id: "custom_credential_delete", group: "Settings deletes", label: "Delete a saved custom provider credential", adminPath: "/admin/access-tokens?tab=access-tokens" },
    { id: "deployment_delete_provider_credential", group: "Settings deletes", label: "Delete a saved deployment provider credential", adminPath: "/admin/access-tokens?tab=access-tokens" },
    { id: "source_control_delete_credential", group: "Settings deletes", label: "Delete a saved source control credential", adminPath: "/admin/access-tokens?tab=access-tokens" },
    { id: "webhooks_delete_subscription", group: "Settings deletes", label: "Delete a webhook subscription", adminPath: "/admin/addons/integrations?tab=webhooks" },
    { id: "identity_role_delete", group: "Settings deletes", label: "Delete a custom role", adminPath: "/admin/roles" },
    { id: "identity_policy_delete", group: "Settings deletes", label: "Delete a custom policy and its permissions", adminPath: "/admin/roles" },
  ]);
});

test("permanent-delete danger copy discloses irreversibility, assistant error and whole-Trash scope", () => {
  assert.deepEqual(PERMANENT_DELETE_DANGERS, [
    "Permanent deletes cannot be undone.",
    "The assistant may misjudge what you mean.",
    "You may not see everything included, such as the whole Trash. Review every row in each confirmation card.",
    "Prefer moving items to Trash so they can be restored.",
  ]);
});

test("disabled-tool guidance names each human destination, including the operation with no screen", () => {
  assert.equal(PERMANENT_DELETE_GUIDANCE,
    "Prefer recoverable Trash. Use a permanent-delete tool only if it is available to you; each call requires a human confirmation of the exact targets. If it is unavailable, reply with a direct link to its human admin screen: " +
    "trash_empty: /admin/trash; " +
    "trash_purge_item: /admin/trash; " +
    "media_purge_asset: /admin/trash; " +
    "comments_purge_comment: /admin/trash; " +
    "identity_user_delete: /admin/trash; " +
    "deployment_ops_unset_secret: there is no Tovu admin screen for this operation; say so; " +
    "external_mcp_delete: /admin/addons/integrations?tab=external-mcp; " +
    "custom_credential_delete: /admin/access-tokens?tab=access-tokens; " +
    "deployment_delete_provider_credential: /admin/access-tokens?tab=access-tokens; " +
    "source_control_delete_credential: /admin/access-tokens?tab=access-tokens; " +
    "webhooks_delete_subscription: /admin/addons/integrations?tab=webhooks; " +
    "identity_role_delete: /admin/roles; " +
    "identity_policy_delete: /admin/roles" +
    ". Never change the owner's chat-delete setting yourself. workspace_delete and collections_execute_cleanup are never available from chat. Secrets, credentials and MCP connections have no Trash screen.");
});
