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
  free: z.array(z.string().min(1)),
});

/** No MCP hint declares cost, so the shipped host overlay declares which tools use credits.
 * A connection matches by the server it reaches or the plugin that provisioned it, never by the
 * name an operator gave it. The overlay records generators, editors and purchases even if only an
 * operator can allow them. A price-only tool's boolean get_cost request submits nothing.
 * Read the shipped file so a missing or malformed policy cannot silently allow paid calls. */
const meteredServers = z.array(meteredServer).nonempty().parse(JSON.parse(readFileSync(
  path.join(resolveProductRoot({}), "content", "agent-plugin-overlays", "metered-servers.json"), "utf8",
))).map(server => ({ ...server, paid: new RegExp(server.paid), priceOnly: new Set(server.priceOnly), free: new Set(server.free) }));

export type ConnectionIdentity = { sourceHost?: string | undefined; provisionedByPluginId?: string | undefined };

type MeteredCall = { connection: ConnectionIdentity; name: string; args: Record<string, unknown> };

function matchingServer(connection: ConnectionIdentity) {
  return meteredServers.find(entry => entry.host === connection.sourceHost || entry.pluginId === connection.provisionedByPluginId);
}

function isPriceCheck({ priceOnly, name, args }: { priceOnly: ReadonlySet<string>; name: string; args: Record<string, unknown> }) {
  const params = { value: args.params };
  return priceOnly.has(name) && isNonArrayRecord(params) && params.value.get_cost === true;
}

export function spendsCredits({ connection, name, args }: MeteredCall, _options = {}): boolean {
  const server = matchingServer(connection);
  if (!server?.paid.test(name)) return false;
  return !isPriceCheck({ priceOnly: server.priceOnly, name, args });
}

/** Only the matched provider's reviewed free tools and exact price requests qualify. */
export function isKnownFreeMeteredCall({ connection, name, args }: MeteredCall, _options = {}): boolean {
  const server = matchingServer(connection);
  if (!server) return false;
  // A paid declaration wins if an overlay accidentally puts the same tool in both groups.
  return (server.free.has(name) && !server.paid.test(name)) || isPriceCheck({ priceOnly: server.priceOnly, name, args });
}
