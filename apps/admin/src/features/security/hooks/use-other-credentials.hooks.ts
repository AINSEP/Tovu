import { bindOtherCredentials } from "@jini-ai/admin/security/host/hooks/use-other-credentials.hooks";
import { OTHER_CREDENTIALS_BINDINGS } from "@/integrations/jini-admin/security-controller-bindings";

export const useWiredOtherCredentials = bindOtherCredentials(OTHER_CREDENTIALS_BINDINGS);
