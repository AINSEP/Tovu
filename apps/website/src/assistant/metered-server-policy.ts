import { readFileSync } from "node:fs";
import path from "node:path";
import { isNonArrayRecord } from "@jini-ai/core";
import { z } from "zod";
import { resolveProductRoot } from "#src/platform/site-dir/product-root";

const meteredServer = z.object({
  host: z.string().min(1),
  pluginId: z.string().min(1),
  paid: z.string().min(1),
  priceOnly: z.array(z.string().min(1)),
});

/** No MCP hint declares cost, so the shipped host overlay declares which tools use credits.
 * A connection matches by the server it reaches or the plugin that provisioned it, never by the
 * name an operator gave it. The overlay records generators, editors and purchases even if only an
 * operator can allow them. A price-only tool's boolean get_cost request submits nothing.
 * Read the shipped file so a missing or malformed policy cannot silently allow paid calls. */
const meteredServers = z.array(meteredServer).nonempty().parse(JSON.parse(readFileSync(
  path.join(resolveProductRoot({}), "content", "agent-plugin-overlays", "metered-servers.json"), "utf8",
))).map(server => ({ ...server, paid: new RegExp(server.paid), priceOnly: new Set(server.priceOnly) }));

export type ConnectionIdentity = { sourceHost?: string | undefined; provisionedByPluginId?: string | undefined };

export function spendsCredits({ connection, name, args }: {
  connection: ConnectionIdentity; name: string; args: Record<string, unknown>;
}, _options = {}): boolean {
  const server = meteredServers.find(entry => entry.host === connection.sourceHost || entry.pluginId === connection.provisionedByPluginId);
  if (!server?.paid.test(name)) return false;
  const params = { value: args.params };
  return !(server.priceOnly.has(name) && isNonArrayRecord(params) && params.value.get_cost === true);
}
