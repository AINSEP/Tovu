/** Thin HTTP binding for the existing plugin host. A live Router per request generation avoids
 * Express stack surgery: disabled/reloaded handlers have no route entry to dispatch to. */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { reportServerFailure } from "../../shared/failure-recording.js";
import { markTerminalResponse } from "../../shared/request-admissions.js";
import { bindHttpMount, createClosingResponder } from "../../shared/observability-middleware.js";
import express, { type Express, type ErrorRequestHandler, type Response } from 'express';
import { createPluginRouteAuthPorts as createAuthPorts, registerPluginContributionRoutes as registerRoutes, type PluginRouteAuthPorts } from '@jini-ai/cms/public-http/routes/plugin-contributions';
import type { RouteDeps } from '../../../routes/types.js';
import { authorizeOrRespond } from '../../admin-http/authorize-guard.js';
import { requireAdminSession } from '../../admin-http/dev-auth.js';
import { activeMemberFromSession } from '@jini-ai/user-management/members/access-resolver';
import { MEMBER_SESSION_COOKIE } from '../http/members.js';
import { readRequestCookie } from '../../../http/request-cookie.js';
import { PUBLIC_JSON_BODY_LIMIT, respondToOversizedBody } from '../../shared/json-body-parsers.js';

export const createPluginRouteAuthPorts = ({ deps }: { deps: RouteDeps }, _optional: Record<string, never> = {}): PluginRouteAuthPorts => createAuthPorts({ deps: {
  workspaceId: deps.workspaceId,
  operatorSession: requireAdminSession(deps),
  authorizeOrRespond: ({ res, params }) => authorizeOrRespond({ res, params, authorize: deps.authorize }),
  activeMemberFromSession: ({ request }) => activeMemberFromSession({ deps: {
    get memberSessionRepo() { return deps.memberSessionRepo; },
    get memberRepo() { return deps.memberRepo; },
    get workspaceId() { return deps.workspaceId; },
    sessionToken: () => readRequestCookie({ request, name: MEMBER_SESSION_COOKIE }),
    nowIso: () => deps.clock.nowIso(),
  } }),
} });

type PluginRouteDeps = Pick<RouteDeps, 'workspaceId' | 'pluginContributions' | 'pluginActivationRepo'>;
type PluginRouteErrorReporter = (required: { pluginId: string; error: unknown }, optional?: Record<string, never>) => void;
const warnPluginRouteFailure: PluginRouteErrorReporter = ({ pluginId, error }, _optional = {}) => console.warn(`[plugins] Plugin '${pluginId}' route failed`, error);

/** Jini 0.7.5 calls onError only for its terminal plugin-handler projection. Keep that
 * response coordinate until Jini can carry the returned reference in the JSON envelope. */
export function registerPluginContributionRoutes(
  { app, deps, auth }: { app: Express; deps: PluginRouteDeps; auth: PluginRouteAuthPorts },
  { onError = warnPluginRouteFailure, reporter }: { onError?: PluginRouteErrorReporter; reporter?: Pick<ErrorReporter, "record"> } = {},
): void {
  const responseScope = new AsyncLocalStorage<Response>();
  const close = createClosingResponder({ reporter }, { surface: "api" });
  const parserErrors: ErrorRequestHandler = function respondToOversizedBodyOrClose(error, req, res, next): void {
    // Preserve Jini's INVALID_BODY and the site's size refusal. Guard faults belong to the host.
    respondToOversizedBody(error, req, res, (cause: unknown) => {
      if (!reporter || (cause as { type?: unknown } | null)?.type === "entity.parse.failed") { next(cause); return; }
      close(cause, req, res, next);
    });
  };
  registerRoutes({ app, deps, auth, kit: {
    Router: () => {
      const router = express.Router();
      if (reporter) {
        router.use(bindHttpMount({}, { template: "/api/p" }));
        router.use((_req, res, next) => responseScope.run(res, next));
      }
      return router;
    },
    parsers: [
      express.json({ limit: PUBLIC_JSON_BODY_LIMIT }),
      express.urlencoded({ limit: PUBLIC_JSON_BODY_LIMIT, extended: false, parameterLimit: 256 }),
      express.text({ limit: PUBLIC_JSON_BODY_LIMIT, type: 'text/*' }),
      express.raw({ limit: PUBLIC_JSON_BODY_LIMIT, type: 'application/octet-stream' }),
    ],
    respondToOversizedBody: reporter ? parserErrors : respondToOversizedBody,
    onError: input => {
      if (!reporter) { onError(input); return; }
      const res = responseScope.getStore();
      const { errorId } = reportServerFailure({ error: input.error, operation: "plugin-contribution.invoke" }, { reporter, res });
      if (!res) return;
      // The pinned plugin adapter calls this hook when it is about to write its failure reply.
      markTerminalResponse({ res }, { errorId });
      if (!res.headersSent) res.setHeader("x-tovu-error-id", errorId);
    },
  } });
}
