/** Host behavior shared by JSON and raw mounts, independent of admin authentication. */
import type { Request, RequestHandler, Response } from "express";
import type { JsonRoutePorts, RouteMountOptions } from "@jini-ai/http-kit";
import { markRouteErrorAnswer, type OriginContext, type RouteErrorPorts, type RouteHostContext, type RouteInputContext, type RouteRequestFacts, type ServerApiError } from "@jini-ai/core/contracts/server";
import { RouteRefusalError, rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { captureRequestFacts } from "#src/platform/express/request-facts";
import type { AdminMountPreflight } from "@jini-ai/http-kit/admin/request-ports";
import { failureReporterOf, reportServerFailure } from "./failure-recording.js";
import { markTerminalResponse } from "./request-admissions.js";
import { servingOriginFor } from "./serving-origin.js";

/** A refusal keeps its flat `{ error, code?, details? }` body; returned core failures use the same flat shape.
 * The answer is marked as the typed refusal it is: http-kit 0.7.43 records an unmarked 5xx host answer as an
 * incident, so a deliberate 503 (a site-wide setup refusal) would otherwise log and record a fault.
 * @complexity O(1).
 */
export function writeRefusal({ res, error }: { res: Response; error: RouteRefusalError }, _optional: Record<string, never> = {}): void {
  markTerminalResponse({ res });
  const { status, body } = error.response;
  markRouteErrorAnswer({ answer: res, failure: { kind: "refusal", status, error: refusalApiError({ body }) } });
  res.status(status).json(body);
}

/** The `ServerApiError` a refusal's flat body names (its `code`, its `error` sentence). */
function refusalApiError({ body }: { body: unknown }, _optional: Record<string, never> = {}): ServerApiError {
  const fields = typeof body === "object" && body !== null ? body as { code?: unknown; error?: unknown } : {};
  return { code: typeof fields.code === "string" ? fields.code : "REFUSED", message: typeof fields.error === "string" ? fields.error : "" };
}

/** Returned parse/handler failures answer like thrown refusals: `{ error: <message>, code, details? }`.
 * Statuses follow core's code table, so a route that needs another status throws `rejectRoute` instead.
 * @complexity O(1).
 */
export function writeReturnedFailure({ res, error, status }: { res: Response; error: ServerApiError; status: number }, _optional: Record<string, never> = {}): void {
  if (error.requestId && /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(error.requestId)) {
    markTerminalResponse({ res }, { errorId: error.requestId });
  }
  res.status(status).json({ error: error.message, code: error.code, ...(error.details === undefined ? {} : { details: error.details }) });
}

/** http-kit's mount options with only the opt-ins a mount was given, so an absent one stays absent.
 *  @complexity O(1). */
export function routeMountOptionsFor<Deps>(
  { bodyParsers, requestDeps }: { bodyParsers?: readonly RequestHandler[] | undefined; requestDeps?: RouteMountOptions<Deps>["requestDeps"] | undefined },
  _optional: Record<string, never> = {},
): RouteMountOptions<Deps> {
  return { ...(bodyParsers ? { bodyParsers } : {}), ...(requestDeps ? { requestDeps } : {}) };
}

/** The spec's `readHeaders` plus the preflight's, so the adapter hands them over; nothing without a preflight.
 * Shared by `mountAdminJsonRoute` and `admin-raw-route-ports.ts`'s `mountAdminRawRoute`.
 * @complexity O(h). */
export function preflightReadHeaders(
  { spec, preflight }: { spec: { readHeaders?: readonly string[] }; preflight: AdminMountPreflight | undefined },
  _optional: Record<string, never> = {},
): { readHeaders?: readonly string[] } {
  if (!preflight) return {};
  return { readHeaders: [...new Set([...(spec.readHeaders ?? []), ...preflight.readHeaders.map((name) => name.toLowerCase())])] };
}

/** A public route's unexpected-failure copy: `operation` for the incident sink, the visitor-safe sentence. */
// RESTORED (w2-217 cut): optional status needed by shared/__tests__/route-mount-support.unit.test.ts.
export interface PublicRouteFailure { operation: string; visitorError: string; status?: number }

/** Build the public (visitor) ports: no session or RBAC; an unexpected failure is reported to the
 * incident sink and the visitor sees only the route's own safe copy plus the error ID.
 * @param required.operation - `<area>:<step>` for `reportServerFailure`.
 * @param required.visitorError - The visitor-safe sentence the hand-written route writes today.
 * @param required.workspaceId - When given, a foreign `:workspaceId` is the shared 404 (opt-in).
 * @complexity O(1) plus the shared incident report.
 */
export function createPublicJsonRoutePorts(
  required: PublicRouteFailure & { workspaceId?: string },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): JsonRoutePorts<object> {
  const { workspaceId } = required;
  return {
    // Opt-in (a mount given `workspaceId`): the same rule and body as `rejectForeignWorkspace`.
    ...(workspaceId === undefined ? {} : { workspace: ({ raw }: { raw: RouteInputContext }) => {
      if (String(raw.params.workspaceId ?? "") !== workspaceId) rejectRoute({ status: 404, error: "workspace was not found" });
    } }),
    onError: ({ res, error }) => {
      if (error instanceof RouteRefusalError) { writeRefusal({ res, error }); return; }
      const incident = reportServerFailure({ error, operation: required.operation }, { reporter: reporter ?? failureReporterOf({ res }), res });
      markTerminalResponse({ res }, incident);
      res.status(required.status ?? 500).json({ error: required.visitorError, errorId: incident.errorId });
    },
    onReturnedError: writeReturnedFailure,
    requestFacts: routeRequestFactsFor,
  };
}

/** The host's `requestFacts` port, bound on every Tovu mount (admin and public, JSON and raw) and
 * consulted only for a spec that opts in. `clientAddress` is the same trust-proxy answer the Jini
 * frontend hooks get (`captureRequestFacts` → `resolveClientIp`); `host` is `req.get("host")` as
 * publish-trust's `originOf` reads it, and `protocol` is `req.protocol` (trust-proxy aware) for the same
 * origin. An absent header leaves its key out. `servingOrigin` is the origin the request was served from
 * (`servingOriginFor`: trust-proxy aware, forwarded host only from a trusted peer); it is computed only when read and is
 * not enumerable, like `localAdmin`, so a spec that answers its facts as JSON keeps its wire, and it is absent
 * (`undefined`) when the Host cannot form an origin.
 * @complexity O(1).
 */
export function routeRequestFactsFor({ req }: { req: Request }, _optional: Record<string, never> = {}): RouteRequestFacts {
  const userAgent = req.get("user-agent");
  const host = req.get("host");
  const facts = { clientAddress: captureRequestFacts({ req }).clientAddress, ...(userAgent === undefined ? {} : { userAgent }), ...(host === undefined ? {} : { host }), protocol: req.protocol };
  return Object.defineProperty(facts, "servingOrigin", { enumerable: false, get: () => servingOriginFor({ req }) }) as RouteRequestFacts;
}

/** The origin policy of a bound mount whose spec never consults one: refuses every request, so a
 *  later `requireSameOrigin` flag without the host's policy fails closed instead of open. */
const denyUnboundOrigin: OriginContext = { originPolicy: { isSameOrigin: () => false } };

/** Refuse, at registration, a wrapper mount without the site's route error reporter (T-GATE). The
 *  type already requires `errors`; this guards an untyped caller (JS, `as never`) before Express is
 *  touched, so an unbound mount can never fall back to the kit's own reporterless incident path.
 * @throws Error naming the path when `errors` is absent.
 * @complexity O(1). */
export function requireRouteErrors(
  { path, errors }: { path: string; errors: RouteErrorPorts | undefined },
  _optional: Record<string, never> = {},
): RouteErrorPorts {
  if (!errors) throw new Error(`route ${path}: mount needs the site's route error reporter — pass \`errors\` (RouteErrorPorts) to the mount`);
  return errors;
}

/** The kit adapter for a bound wrapper mount: the site's error ports, plus the given origin policy
 *  or the fail-closed {@link denyUnboundOrigin}.
 * @complexity O(1). */
export function routeAdapterFor(
  { origin, errors }: { origin: OriginContext | undefined; errors: RouteErrorPorts },
  _optional: Record<string, never> = {},
): { adapter: RouteHostContext & { errors: RouteErrorPorts } } {
  return { adapter: { ...(origin ?? denyUnboundOrigin), errors } };
}

