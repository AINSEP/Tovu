/** Tovu compatibility shim (A10c seam). The portable body lives in `@jini-ai/agent-plugins/connect`; these
 * entries bind Tovu's credential token rule (R1). */
import type { PluginCredentialsPort } from "@jini-ai/agent-plugins/site/service-ports";
import { tovuTokenValidator } from "./access-token-tool.js";
import type { ResolvedAgentPluginForConnect } from "@jini-ai/agent-plugins/connect";
import {
  checkAgentPluginAccessToken as checkWithPorts,
  type TokenCheckOutcome,
} from "@jini-ai/agent-plugins/connect";

/** Same signature as the pre-seam entry; never throws, never returns or logs the token. */
export function checkAgentPluginAccessToken(
  deps: {
    readonly workspaceId: string;
    readonly credentials: Pick<PluginCredentialsPort, "probe">;
    readonly resolveInstalledPlugin: (pluginId: string) => Promise<ResolvedAgentPluginForConnect | null>;
  },
  input: { readonly pluginId: string; readonly token: string },
): Promise<TokenCheckOutcome> {
  return checkWithPorts({ deps: { workspaceId: deps.workspaceId, credentials: deps.credentials, resolveInstalledPlugin: deps.resolveInstalledPlugin, tokenValidator: tovuTokenValidator }, input });
}
