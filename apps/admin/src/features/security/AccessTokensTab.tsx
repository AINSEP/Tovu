import { bindAccessTokensTab } from "@jini-ai/admin/security/host/AccessTokensTab";
import { ACCESS_TOKENS_TAB_BINDINGS } from "@/integrations/jini-admin/security-credential-bindings";

export { OTHER_CREDENTIAL_ENTRY_DEPS } from "@/integrations/jini-admin/security-credential-bindings";

export const AccessTokensTab = bindAccessTokensTab(ACCESS_TOKENS_TAB_BINDINGS);
