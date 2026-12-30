import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import { z } from "zod/v3";
import { ADMIN_OWNER_ACTIONS } from "@tovu/contracts/admin-owner-actions";

import { browserTelemetryRoute } from "@jini-ai/cms/admin-http/routes/system/browser-telemetry";
import { ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL, createRateLimiter, type RateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRequestFactsFor } from "#src/server/inbound/admin-http/admin-request-facts";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The admin browser-telemetry registrar (RT-K1-adm-system-2): mounts the Jini spec
 * `@jini-ai/cms/admin-http/routes/system/browser-telemetry` with this host's per-principal budget
 * (`ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL`), its tracker and the session layer's credential kind.
 */

type AdminBrowserTelemetryDeps = Pick<RouteDeps, "clock" | "tracker">;

const MAX_LOGGED_MESSAGE_CHARS = 300;
const screenLogger = createJsonConsoleLogger({ event: "admin.screen.error" });

const ownerAction = z.object({ type: z.literal("action"), action: z.enum(ADMIN_OWNER_ACTIONS) }).strict();

function handleBrowserTelemetry(required: Parameters<typeof browserTelemetryRoute.handle>[0], _optional = {}) {
  const { input, deps } = required;
  const parsed = ownerAction.safeParse(input.body);
  if (!parsed.success) return browserTelemetryRoute.handle(required);
  const tracker = { ...deps.tracker, capture: () => deps.tracker.capture({ name: "admin_action_taken", userId: "admin" },
    { properties: { action: parsed.data.action } }) };
  // Jini's existing session and rate gates still own admission. Only the admitted capture is adapted.
  return browserTelemetryRoute.handle({
    ...required, input: { ...input, body: { type: "pageview", route: "/admin" } }, deps: { ...deps, tracker },
  });
}


/**
 * The reference the person was shown must be findable on this machine: the tracker sends nothing
 * while analytics is off. The message arrives already scrubbed; the route budget bounds the volume.
 */
function withServerLogLine(tracker: AdminBrowserTelemetryDeps["tracker"]): AdminBrowserTelemetryDeps["tracker"] {
  return {
    ...tracker,
    error: (required, optional) => {
      const route = String(optional?.context?.attributes?.route ?? "/admin");
      const message = String(required.error instanceof Error ? required.error.message : required.error);
      screenLogger.warn({ message: message.replace(/\s+/g, " ").slice(0, MAX_LOGGED_MESSAGE_CHARS) }, { meta: { route } });
      tracker.error(required, optional);
    },
  };
}

/** This route's own per-principal budget (a browser with a render loop must not flood a vendor). */
export function createBrowserTelemetryLimiter(deps: Pick<RouteDeps, "clock">): RateLimiter {
  return createRateLimiter({ profile: ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL, clock: deps.clock });
}

/**
 * Registers `POST /api/admin/v1/telemetry` (behind `requireAdminSession`, like all of `/api/admin`).
 * The path has no `:workspaceId` (deployment-level: no workspace guard) and the spec asks for no
 * permission, so the port fields are inert: the authorizer fails closed should a later edit call it.
 * @complexity O(1) setup.
 */
export function registerAdminBrowserTelemetryRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminBrowserTelemetryDeps }, { limiter = createBrowserTelemetryLimiter(deps) }: { limiter?: RateLimiter } = {}): void {
  mountAdminJsonRoute({ errors,
    app,
    spec: { ...browserTelemetryRoute, readHeaders: ["content-length"], handle: handleBrowserTelemetry },
    deps: {
      workspaceId: "",
      authorize: async () => ({ allowed: false, reason: "browser telemetry authorizes no permission" }),
      tracker: withServerLogLine(deps.tracker),
      limiter,
      // `context` is the principal copy these admin ports authenticated (the spec only narrows its type).
      credentialKind: ({ context }) => adminRequestFactsFor({ context: context as OperatorPrincipalRecord | undefined }).credentialKind,
    },
  }, { failure: { operation: "routes/system/browser-telemetry", code: "INTERNAL_ERROR" } });
}
