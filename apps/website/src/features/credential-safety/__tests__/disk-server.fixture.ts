import { createRateLimiter, OUTBOUND_CALL_PER_IP } from "#src/contracts/core/rate-limit/rate-limit";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
/** A real HTTP server used only by disk-leak.test; stdout/stderr are its on-disk server log. */
import express from 'express';
import { createServer } from 'node:http';
import { openContentDb } from '../../../platform/db/sqlite/content-db.js';
import { SqliteExternalMcpServerRepo } from "../../external-mcp/external-mcp-repo.sqlite.js";
import { InMemoryExternalMcpToolApprovalRepo } from '../../../assistant/external-mcp-tool-approval-adapters.js';
import { InMemoryKeyring } from '../../webhooks/keyring.env.js';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { registerAdminExternalMcpListRoute, registerAdminExternalMcpPutRoute } from '#src/server/runtime/composition/modules/external-mcp';
import { registerAdminExternalMcpProbeRoute, type ExternalMcpProbeRouteDeps } from '#src/server/runtime/composition/modules/external-mcp';

const db = openContentDb({ filePath: process.argv[2]! });
db.$client.pragma('journal_mode = WAL');
db.$client.pragma('wal_autocheckpoint = 0');
const workspaceId = 'credential-safety';
db.$client.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run(workspaceId, workspaceId, workspaceId, '1970-01-01T00:00:00.000Z');
const keyring = new InMemoryKeyring();
const deps: ExternalMcpProbeRouteDeps = {
  workspaceId, clock: { nowMs: () => Date.now(), nowIso: () => new Date().toISOString() },
  authorize: async () => ({ allowed: true, reason: 'matched' }),
  externalMcpServerRepo: new SqliteExternalMcpServerRepo({ store: db }),
  externalMcpToolApprovalRepo: new InMemoryExternalMcpToolApprovalRepo(),
  builtInExternalMcpServerIds: [], observability: createNoopObservabilityPort({}),
  siteAssistantSecretKeyring: keyring, siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }),
  // A hostile upstream error with a credential is the regression: production must discard its text.
  connect: async ({ spec }) => { throw Object.assign(new Error(`hostile upstream ${spec.headers?.authorization ?? ''}`), { status: 401 }); },
};
const app = express();
app.use(express.json());
app.use((_request, response, next) => {
  response.locals.principal = { id: 'test-owner' };
  response.on('finish', () => console.log(JSON.stringify({ status: response.statusCode })));
  next();
});
registerAdminExternalMcpPutRoute({ errors: createRouteIncidentReporter().errors, app, deps });
registerAdminExternalMcpListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
registerAdminExternalMcpProbeRoute({ errors: createRouteIncidentReporter().errors, app, deps, limiter: createRateLimiter({ profile: OUTBOUND_CALL_PER_IP, clock: deps.clock }) });
const server = createServer(app);
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') process.send?.({ url: `http://127.0.0.1:${address.port}` });
});
process.on('SIGTERM', () => {
  server.closeAllConnections();
  server.close(() => { db.$client.close(); process.exit(0); });
});
