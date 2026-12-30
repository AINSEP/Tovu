import type { CapabilityDef } from "@jini-ai/core/contracts/capabilities";

export const CHOOSE_WORKING_FOLDER_CAPABILITY = {
  id: "admin.choose_working_folder",
  description: "Open the native folder picker on the computer running Tovu. The person chooses a directory for the chat or cancels. Takes no path or other arguments. Uses the existing composer folder picker and its local admin session permission. Returns whether the person selected a folder.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;

export const PREPARE_API_KEY_PRINCIPAL_CAPABILITY = {
  id: "admin.prepare_api_key_principal",
  description: "Prepare a grantless machine principal for an API key using the attached authenticated admin session. Pass a display name, such as the service using the principal. Returns its ID and status. Key issuance and permission grants are separate administrative actions.",
  inputSchema: { type: "object", properties: { displayName: { type: "string" } }, required: ["displayName"], additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;

export const REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY = {
  id: "admin.request_policy_permission_removal",
  description: "Open the Remove permission dialog for a custom policy. Open Roles and Permissions first. Pass policyId and policyPermissionId from identity_policy_list_permissions. If it returns loading-permissions, retry when the rows appear. The grant is removed only after a person confirms in the dialog or approves the deletion card for the assistant's click.",
  inputSchema: { type: "object", properties: { policyId: { type: "string" }, policyPermissionId: { type: "string" } },
    required: ["policyId", "policyPermissionId"], additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;

export const OPEN_USER_PASSWORD_RESET_CAPABILITY = {
  id: "admin.open_user_password_reset",
  description: "Open the Users screen's secure reset-password form for the selected person. Open Users first and pass the principalId from the user list. The person enters and submits the new password in the form. Returns that input is required.",
  inputSchema: { type: "object", properties: { principalId: { type: "string" } }, required: ["principalId"], additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;

export const PREPARE_SITE_OWNER_SETUP_CAPABILITY = {
  id: "admin.prepare_site_owner_setup",
  description: "Put a new local site's folder name in the existing New site form so the person can set its first admin password privately. Open Sites on the New site tab first. Pass only name. The person submits the original form when ready.",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;
