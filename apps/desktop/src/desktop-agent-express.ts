import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type express from "express";
import { createLocalSameOriginPolicy } from "@jini-ai/core/contracts/server";
import type { AssistantBridgeAppPort } from "@jini-ai/daemon/host";
import { NO_OPERATION_TRACKING, type daemonRouteHost as makeRouteHost, type mountJiniRoutes as mountRoutes } from "../../website/src/platform/express/jini-routes.ts";
import { recordHttpFailure } from "../../website/src/server/inbound/shared/failure-recording.ts";
import { DAEMON_ORIGIN_CONFIG } from "../../website/src/server/inbound/assistant/daemon-origin-policy.ts";

type Pad = Record<string, never>;
type Prepared = Awaited<ReturnType<AssistantBridgeAppPort["prepare"]>>;
type Lease = Awaited<ReturnType<Prepared["listen"]>>;

const JSON_LIMIT_BYTES = 4 * 1024 * 1024;

function closeServer({ server }: { server: Server }, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const disconnect = () => server.closeAllConnections();
    server.close(error => {
      signal?.removeEventListener("abort", disconnect);
      if (error) { reject(error); return; }
      resolve();
    });
    if (signal?.aborted) disconnect();
    else signal?.addEventListener("abort", disconnect, { once: true });
  });
}

function listenOnLoopback(
  { app, host, port, onListening }: { app: express.Express; host: "127.0.0.1"; port: 0; onListening: (required: { port: number }) => void },
  _optional: Pad = {},
): Promise<Lease> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    const onError = (error: Error) => {
      server.removeListener("listening", onBound);
      reject(error);
    };
    const onBound = () => {
      server.removeListener("error", onError);
      const { port: boundPort } = server.address() as AddressInfo;
      onListening({ port: boundPort });
      resolve({
        url: `http://${host}:${boundPort}`,
        close: (_required, options = {}) => closeServer({ server }, options),
      });
    };
    server.once("error", onError);
    server.once("listening", onBound);
  });
}

function prepareJsonParser({ express }: { express: typeof import("express") }, _optional: Pad = {}): express.RequestHandler {
  const parse = express.json({ limit: JSON_LIMIT_BYTES });
  return (req, res, next) => parse(req, res, (error?: unknown) => {
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? "request body too large" : "invalid request body" });
      return;
    }
    next(error);
  });
}

function closeBridgeFailure(
  { reporter }: { reporter: Parameters<AssistantBridgeAppPort["prepare"]>[0]["reporter"] },
  _optional: Pad = {},
): express.ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const { errorId } = recordHttpFailure({ req, res, error, operation: "desktop-chat.bridge" }, { reporter });
    if (res.headersSent) { res.destroy(); return; }
    res.status(500).set("Cache-Control", "no-store").json({
      error: "Tovu could not complete the assistant request. Try again.", errorId,
    });
  };
}

/** Tovu's bounded Express adapter. Jini supplies the authenticated route list and owns the lease. */
export function createDesktopExpressBridge(
  { hostEnv, express, daemonRouteHost, mountJiniRoutes }: {
    hostEnv: Readonly<Record<string, string | undefined>>;
    express: typeof import("express");
    daemonRouteHost: typeof makeRouteHost;
    mountJiniRoutes: typeof mountRoutes;
  },
  _optional: Pad = {},
): AssistantBridgeAppPort {
  return {
    prepare: ({ reporter, authenticate }, _optional = {}) => {
      const app = express();
      app.use((req, res, next) => {
        const decision = authenticate({ authorization: req.header("authorization") });
        if (decision.allowed) { next(); return; }
        res.status(decision.status).json({ error: decision.error });
      });
      app.use(prepareJsonParser({ express }));
      let boundPort = 0;
      const originPolicy = createLocalSameOriginPolicy({ port: () => boundPort, env: hostEnv,
        config: DAEMON_ORIGIN_CONFIG,
      });
      const routeHost = daemonRouteHost({ context: { originPolicy }, parserLimitBytes: JSON_LIMIT_BYTES,
        errors: { reporter, observability: NO_OPERATION_TRACKING },
      });
      let closingInstalled = false;
      return {
        routeHost,
        mount: ({ routes }, _optional = {}) => mountJiniRoutes({ app, routes }, { reporter }),
        listen: ({ host, port }, _optional = {}) => {
          // Express only forwards route failures to error middleware mounted after the routes.
          if (!closingInstalled) { app.use(closeBridgeFailure({ reporter })); closingInstalled = true; }
          return listenOnLoopback({ app, host, port, onListening: next => { boundPort = next.port; } });
        },
      };
    },
  };
}
