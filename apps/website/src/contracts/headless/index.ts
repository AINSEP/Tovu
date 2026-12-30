/** Browser-safe contracts and metadata only; behavior lives with its feature owner. */
export { CREDENTIAL_SAVE_TOOL_ID, SECRET_FORM_CARD_DEFINITIONS } from './secret-form-cards.js';
export { PERMANENT_DELETE_TOOLS, PERMANENT_DELETE_TOOL_IDS, ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_KEY, ASSISTANT_PERMANENT_DELETES_WRITE_REASON, PERMANENT_DELETE_DANGERS, DEFAULT_PERMANENT_DELETES_POLICY, PERMANENT_DELETE_GUIDANCE } from './assistant-permanent-deletes-policy.js';
export { ASSISTANT_EXECUTION_APPROVAL_SETTINGS, TOOL_APPROVAL_POLICY, EXTENSION_TOOL_APPROVAL_POLICY, directPageAction } from './assistant-tool-approval-policy.js';
export { adminControlApproval } from './admin-page-control-handles.js';
export type { ApplyExtensionApprovalPolicy } from './assistant-tool-approval-policy.js';
export { PLUGIN_INSTALL_SOURCE_SCHEMA } from './plugin-install-source.js';
export { adminPageAction, isAdminPageAction, isAdminPageMutation, ADMIN_PAGE_ACTION_QUERY, ADMIN_PAGE_ACTION_CHECK, type AdminPageAction } from "./admin-page-action.js";
export { unavailableFrontendToolIds, type PageToolControl } from "./frontend-page-tools.js";
export { EXECUTION_NAMESPACE, BYOK_HARNESS_KEY, BUILTIN_BYOK_HARNESS, LOCAL_BYOK_HARNESS, LOCAL_BYOK_UNAVAILABLE } from "./assistant-execution-engine.js";
