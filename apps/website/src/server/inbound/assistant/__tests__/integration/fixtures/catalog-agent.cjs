// Deterministic CLI boundary: discovery probes and one live, idle run; no model or network.
const fs = require('node:fs');
const credentialFile = "CATALOG_CREDENTIAL_FILE";
if (process.argv.includes('--version')) {
  console.log('2.1.309 (Claude Code)');
} else if (process.argv.includes('--help')) {
  console.log('--output-format --input-format --verbose --include-partial-messages --permission-mode --allowedTools --disallowedTools --mcp-config --strict-mcp-config');
} else if (process.argv.includes('auth') && process.argv.includes('status')) {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'catalog-fixture' }));
} else {
  const configIndex = process.argv.indexOf('--mcp-config');
  const configArg = process.argv[configIndex + 1];
  if (configIndex < 0 || !configArg) throw new Error('The fixture agent requires an MCP configuration.');
  const config = JSON.parse(configArg.startsWith('{') ? configArg : fs.readFileSync(configArg, 'utf8'));
  const bridge = config.mcpServers?.jini;
  const token = bridge?.env?.JINI_DAEMON_TOKEN;
  if (typeof token === 'string' && token) {
    // Stdio supplies the daemon bearer directly. HTTP's Authorization header belongs to
    // its separate MCP listener; the daemon preload observes the real bearer in that case.
    fs.writeFileSync(`${credentialFile}.tmp`, JSON.stringify({ token }), { mode: 0o600 });
    fs.renameSync(`${credentialFile}.tmp`, credentialFile);
  } else if (bridge?.type !== 'http' || !bridge.url) {
    throw new Error('The fixture agent requires an injected tool connection.');
  }
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: `catalog:${process.pid}` }));
  // EOF alone does not keep a Node process alive. Retain ownership until cancellation,
  // even if the driver closes stdin, so terminal cleanup cannot revoke the catalog bearer.
  setInterval(() => {}, 60_000);
  process.stdin.resume();
}
