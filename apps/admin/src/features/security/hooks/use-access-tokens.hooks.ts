import { bindAccessTokens } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import { ACCESS_TOKENS_BINDINGS } from "@/integrations/jini-admin/security-controller-bindings";

export const useWiredAccessTokens = bindAccessTokens(ACCESS_TOKENS_BINDINGS);
