// Deterministic CLI boundary: discovery probes and one live, idle run; no model or network.
const fs = require('node:fs');
const credentialFile = "CATALOG_CREDENTIAL_FILE";
function findToken(value) {
  if (!value || typeof value !== 'object') return undefined;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'JINI_DAEMON_TOKEN' && typeof child === 'string') return child;
    if (key.toLowerCase() === 'authorization' && typeof child === 'string') return child.replace(/^Bearer /, '');
    const nested = findToken(child);
    if (nested) return nested;
  }
}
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
  const token = findToken(config);
  if (!token) throw new Error('The fixture agent requires an injected run credential.');
  // The parent must see either no credential or a complete JSON record.
  fs.writeFileSync(`${credentialFile}.tmp`, JSON.stringify({ token }), { mode: 0o600 });
  fs.renameSync(`${credentialFile}.tmp`, credentialFile);
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: `catalog:${process.pid}` }));
  // Retain live-run ownership until the test stops the daemon.
  process.stdin.resume();
}
