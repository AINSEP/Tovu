import { parseApiConnectionsFile as parseDeclarations } from "@jini-ai/integrations/api-connections";

/** Direct parser assertions use the same namespace as the host contribution loader. */
export function parseApiConnectionsFile({ raw }: { readonly raw: string }, _optional: Record<string, never> = {}) {
  return parseDeclarations({ raw, clientNamespace: "TOVU_" });
}
