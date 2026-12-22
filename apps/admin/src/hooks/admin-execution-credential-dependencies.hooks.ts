import { loadAdminExecutionCredential, saveAdminExecutionCredential } from "../lib/execution-settings";
import type { AdminExecutionCredentialPatch } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import type { AdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";

/**
 * @file The only place this hook's port reaches `lib/execution-settings` — see
 * `@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks`'s file header for why the split exists. The port type, its unset view and its in-memory
 * fake live beside it in Jini; this host file keeps only the live binding.
 */

/** A settings save always names a model; a key save does not, even when it names the endpoint. A
 *  settings save leaves a blank Max tokens field out of the patch, which the server reads as "keep",
 *  so `0` is how it is told to remove the limit. */
function withExplicitMaxTokens({ patch }: { patch: AdminExecutionCredentialPatch }): AdminExecutionCredentialPatch {
  return patch.model !== undefined && patch.maxTokens === undefined ? { ...patch, maxTokens: 0 } : patch;
}

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. */
export const defaultAdminExecutionCredentialPort: AdminExecutionCredentialPort = {
  loadAdminExecutionCredential,
  saveAdminExecutionCredential: ({ patch }, _options = {}) => saveAdminExecutionCredential(withExplicitMaxTokens({ patch })),
};
