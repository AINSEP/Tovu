import { createExternalMcpStdioVerification } from "@jini-ai/mcp/federation/external-mcp-probe";
import type { ExternalMcpToolDeps } from "@jini-ai/core/contracts/site/external-mcp-tool-ports";
import { connectMcpHttpSession, connectStdioProbeSession } from "#src/assistant/index";
import { createProbeExternalMcpServer, type ExternalMcpProbeServiceDeps } from "#src/features/external-mcp/external-mcp-host-copy";
import { externalMcpStorePorts } from "#src/features/external-mcp/external-mcp-store";

/** The one saved-server probe the admin route and the assistant tools share, bound to Tovu's MCP
 *  client identity here in composition (features may not value-import `src/assistant`). */
export const probeExternalMcpServer = createProbeExternalMcpServer({ connectHttpSession: connectMcpHttpSession });

type KnownToolNames = NonNullable<ExternalMcpToolDeps["externalMcpKnownToolNames"]>;

/** The assistant tools' probe, which unlike the admin route's also starts a saved local command.
 * A command that is switched off has no live connection, so this listing is the only thing that lets
 * chat turn it on with named tools.
 * @param required.frozenToolNames - The live federation's listing, used when nothing was probed.
 * @returns The probe, and the listing lookup the access review reads.
 */
export function createAssistantExternalMcpProbe(
  { frozenToolNames }: { frozenToolNames?: KnownToolNames | undefined },
  { connect = connectStdioProbeSession }: { connect?: typeof connectStdioProbeSession } = {},
) {
  const listings = new Map<string, { admissionRevision: string; names: readonly string[] }>();
  const knownToolNames: KnownToolNames = (required) => {
    const listed = listings.get(required.serverId);
    if (listed?.admissionRevision === required.admissionRevision) return listed.names;
    return frozenToolNames?.(required) ?? null;
  };
  const probe = ({ deps, serverId }: { deps: ExternalMcpProbeServiceDeps; serverId: string }) => probeExternalMcpServer({
    serverId,
    deps: { ...deps, stdioVerification: createExternalMcpStdioVerification({
      store: { ...externalMcpStorePorts, sealer: deps.siteAssistantSecretSealer, oauth: deps.externalMcpOAuth?.tokenResolver },
      // The command is already saved on the site, and starting it is not spend, post, send or delete.
      approve: async () => true,
      connect,
      remember: ({ serverId: id, admissionRevision, names }) => { listings.set(id, { admissionRevision, names }); },
    }) },
  });
  return { probe, knownToolNames };
}
