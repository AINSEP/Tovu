import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Apply the site's MCP projection to a copied package. A desktop OAuth proxy takes a credential
 * supplied by the desktop host on each call. Site federation provisions every declared stdio server,
 * so carrying such a proxy here would start it without its host's credential broker.
 * @complexity O(n) in desktop OAuth declarations, plus reading and writing the copied config.
 */
export function projectBundledAgentPluginMcp({ pluginDir }: { pluginDir: string }, _optional = {}): void {
  const manifest = JSON.parse(readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as {
    extensions?: { difm?: { oauth?: Record<string, { proxyServer?: string }> } };
  };
  const desktopOAuth = Object.values(manifest.extensions?.difm?.oauth ?? {});
  if (desktopOAuth.length === 0) return;
  const file = path.join(pluginDir, 'mcp.json');
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, { type?: string }> };
  const { mcpServers } = config;
  if (!mcpServers) return;
  const removed = desktopOAuth.map(connection => connection?.proxyServer)
    .filter((server): server is string => typeof server === 'string' && mcpServers[server]?.type === 'stdio');
  if (removed.length === 0) return;
  for (const server of removed) delete mcpServers[server];
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}
