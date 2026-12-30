import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import { createFrontendControl } from "@jini-ai/daemon/http";
import { adminFrontendOwner, adminFrontendRunOwner } from "#src/assistant/admin-frontend-owner";
import { RUN_PRINCIPAL_HEADER } from "#src/assistant/daemon-access";
import { FRONTEND_CONTROL_CAPABILITIES } from "#src/assistant/frontend-control-capabilities";
import { daemonRouteHost, mountJiniRoutes, nodeSessionTimer } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

export async function serveFrontendRoutes({ principalId, workspaceId }: { principalId: string; workspaceId: string }, _optional = {}) {
  const streamOwners: unknown[] = [];
  const frontend = createFrontendControl({
    capabilities: FRONTEND_CONTROL_CAPABILITIES,
    setTimer: nodeSessionTimer,
    resolveBindOwner: ({ request }) => adminFrontendRunOwner({ contextRef: request.contextRef, workspaceId }),
    resolveBindToken: ({ request }) => (JSON.parse(request.contextRef) as { frontendBindToken?: string }).frontendBindToken,
    session: {
      resolveOwner: async (input) => {
        const owner = adminFrontendOwner({ ...input, workspaceId: input.request.headers.get("x-fixture-site") ?? workspaceId });
        if (input.request.method === "GET") streamOwners.push(owner);
        return owner;
      },
    },
  });
  const app = express();
  app.use((req, _res, next) => {
    // Stand in for the proxy's authenticated principal stamp. Ownership is resolved by Tovu.
    req.headers[RUN_PRINCIPAL_HEADER] = req.get("x-fixture-person") ?? principalId;
    next();
  });
  const host = daemonRouteHost({ context: { originPolicy: { isSameOrigin: () => true } },
    parserLimitBytes: 1024 * 1024, errors: createRouteIncidentReporter().errors });
  mountJiniRoutes({ app, routes: frontend.routes({ host }) });
  const server = app.listen(0, "127.0.0.1");
  const close = () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
  await once(server, "listening");
  const registry = createToolRegistry({});
  for (const registration of frontend.toolRegistrations) registry.register(registration);
  const executor = createToolExecutor({ registry });
  return { frontend, registry, executor, close, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, streamOwners };
}
