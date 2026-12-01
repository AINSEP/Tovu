import { federateSession as enumerateSession } from "@jini-ai/mcp/federation";
import { buildFederatedMcpRegistrations, toJiniFederationDeps } from "../../registrations.js";

/** Exercise Jini's one-time enumeration with the same host policy builder used at boot. */
export function federateSession(
  required: Omit<Parameters<typeof buildFederatedMcpRegistrations>[0], "tools">,
  _optional: Record<string, never> = {},
) {
  return enumerateSession({
    ...required,
    deps: toJiniFederationDeps({ deps: required.deps }),
    buildRegistrations: params => buildFederatedMcpRegistrations({ ...params, deps: required.deps }),
  });
}
