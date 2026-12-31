/** These commands are available only in a run authenticated by the admin session. */
export const SESSION_CHAT_TOOL_IDS = new Set([
  "identity_api_key_list", "identity_api_key_revoke", "identity_api_key_create_principal", "identity_policy_add_permission",
]);
