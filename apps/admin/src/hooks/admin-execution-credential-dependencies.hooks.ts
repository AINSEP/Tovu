import { loadAdminExecutionCredential, saveAdminExecutionCredential } from "../lib/execution-settings";
import type { AdminExecutionCredentialPatch } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import type { AdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";

/**
 * @file The only place this hook's port reaches `lib/execution-settings` — see
 * `@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks`'s file header for why the split exists. The port type, its unset view and its in-memory
 * fake live beside it in Jini; this host file keeps only the live binding.
 */

/** A settings save (it names a protocol; a key-only save does not) leaves a blank Max tokens field
 *  out of the patch, which the server reads as "keep". `0` is how it is told to remove the limit. */
function withExplicitMaxTokens({ patch }: { patch: AdminExecutionCredentialPatch }): AdminExecutionCredentialPatch {
  return patch.protocol !== undefined && patch.maxTokens === undefined ? { ...patch, maxTokens: 0 } : patch;
}

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. */
export const defaultAdminExecutionCredentialPort: AdminExecutionCredentialPort = {
  loadAdminExecutionCredential,
  saveAdminExecutionCredential: ({ patch }, _options = {}) => saveAdminExecutionCredential(withExplicitMaxTokens({ patch })),
};
