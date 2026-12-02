import { bindSecurity } from "@jini-ai/admin/security/react/live/Security";
import { SECURITY_PAGE_BINDINGS } from "@/integrations/jini-admin/security-page-bindings";

export const Security = bindSecurity(SECURITY_PAGE_BINDINGS);
