import type { Server } from "node:http";
import type express from "express";
import { createLocalSameOriginPolicy } from "@jini-ai/core/contracts/server";
import type { AssistantBridgeAppPort } from "@jini-ai/daemon/host";
import { NO_OPERATION_TRACKING, type daemonRouteHost as makeRouteHost, type mountJiniRoutes as mountRoutes } from "../../website/src/platform/express/jini-routes.ts";
import { DAEMON_ORIGIN_CONFIG } from "../../website/src/server/inbound/assistant/daemon-origin-policy.ts";

type Pad = Record<string, never>;
type Prepared = Awaited<ReturnType<AssistantBridgeAppPort["prepare"]>>;
type Lease = Awaited<ReturnType<Prepared["listen"]>>;

const JSON_LIMIT_BYTES = 4 * 1024 * 1024;

class DesktopBridgeAddressError extends Error {
  constructor(_required: Pad, _optional: Pad = {}) {
    super("The desktop assistant bridge did not bind a TCP address.");
    this.name = "DesktopBridgeAddressError";
  }
}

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
      const address = server.address();
      if (address === null || typeof address === "string") {
        const error = new DesktopBridgeAddressError({});
        void closeServer({ server }).then(() => reject(error), () => reject(error));
        return;
      }
      onListening({ port: address.port });
      let closing: Promise<void> | undefined;
      resolve({
        url: `http://${host}:${address.port}`,
        close: (_required, options = {}) => (closing ??= closeServer({ server }, options)),
      });
    };
    server.once("error", onError);
    server.once("listening", onBound);
  });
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
      app.use(express.json({ limit: JSON_LIMIT_BYTES }));
      const answerParserError: express.ErrorRequestHandler = (error: unknown, _req, res, _next) => {
        const status = (error as { status?: unknown } | null)?.status;
        if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 500) {
          res.status(status).json({ error: status === 413 ? "request body too large" : "invalid request body" });
          return;
        }
        reporter.record({ error, step: "Read desktop bridge request", operation: "desktop-chat.bridge" });
        res.status(500).json({ error: "could not read request body" });
      };
      app.use(answerParserError);
      let boundPort = 0;
      const originPolicy = createLocalSameOriginPolicy({ port: () => boundPort, env: hostEnv,
        config: DAEMON_ORIGIN_CONFIG,
      });
      const routeHost = daemonRouteHost({ context: { originPolicy }, parserLimitBytes: JSON_LIMIT_BYTES,
        errors: { reporter, observability: NO_OPERATION_TRACKING },
      });
      return {
        routeHost,
        mount: ({ routes }, _optional = {}) => mountJiniRoutes({ app, routes }, { reporter }),
        listen: ({ host, port }, _optional = {}) => listenOnLoopback({ app, host, port, onListening: next => { boundPort = next.port; } }),
      };
    },
  };
}
