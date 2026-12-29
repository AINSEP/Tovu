import { failureReporterOf, adminFailureResponse, type BoundFailurePorts } from "#src/server/inbound/shared/admin-failure";
import type { Response } from "express";

import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { pluginHookFailedBody } from "./plugin-hook-error.js";
import { widgetDomainErrorToResponse, type WidgetErrorResponse } from "@jini-ai/cms/admin-http/http/widgets";

/**
 * @file Response DTOs + typed-error -> HTTP mapping for the admin `widgets` HTTP surface
 * (SPEC-043, ADR-047). Mirrors `apps/website/src/server/inbound/admin-http/http/menus.ts`'s split: HTTP-facing serialization +
 * error mapping only — no widgets business logic lives here (that stays in `widgets/*.ts`).
 *
 * Every admin `widgets` route (`server/routes/admin/widgets/*.ts`) is a `RouteRegistrar`
 * (`server/routes/types.ts`) — no widened deps type is needed the way `MenuRouteDeps` needed one,
 * since every dependency a widgets route needs (`entryRepo`, `contentTypeRepo`, `entryRefsRepo`,
 * `widgetBindingRepo`, `clock`, `idGen`, `outbox`, `authorize`) already lives directly on the base
 * `RouteDeps` (added by this same dispatch).
 */

// REQ-34 where-used response shaping belongs to Jini/packages/cms/src/widgets/where-used.ts; the
// response DTOs and the widgets domain's own error table live in `@jini-ai/cms/admin-http/http/widgets`.

/**
 * Pure typed-error -> `{status, body}` mapping, mirroring the `{error, code, ...}` envelope shape
 * `apps/website/src/server/inbound/admin-http/routes/menus/create.ts` and every other admin route in this codebase already establish.
 * `mapWidgetErrorToResponse` below is the usual way to consume this (send it straight to `res`);
 * exported separately for the rare caller (`agent-tools.ts`'s `widgets.create` — Fable adversarial-
 * review fix, 2026-07-21, Finding D) that needs to merge extra fields into the body before sending,
 * since a `Response` can only be finalized once.
 */
export function widgetErrorToResponse({ err }: { err: unknown }, options: BoundFailurePorts & { res?: Response }): WidgetErrorResponse {
  // `res` takes the incident receipt: without it the route mount sees an unreported 500 and records it again.
  return knownWidgetErrorToResponse({ err }) ?? adminFailureResponse({ error: err, reporter: options.reporter, res: options.res }, { operation: "http/widgets" });
}

/**
 * The typed rungs of {@link widgetErrorToResponse} alone: `undefined` for anything unmapped, so a
 * Jini route spec (`@jini-ai/cms/admin-http/routes/widgets/preview`, injected as `mapWidgetError`)
 * rethrows it to its mount's `http/widgets` operation-copy 500 — the same failure this ladder's
 * fallback writes — instead of minting that 500 here without the request's tracker.
 */
export function knownWidgetErrorToResponse({ err }: { err: unknown }, _optional: Record<string, never> = {}): WidgetErrorResponse | undefined {
  // The admin surface's outward copy for a classified widgets error is that error's own message.
  const mapped = widgetDomainErrorToResponse({ err, outwardErrorMessage: ({ error }) => error.message });
  if (mapped) return mapped;
  // A post/page save under an embed insert/remove/reorder or a widget tool route can be refused by
  // a plugin's beforeSave hook — the same fixed-text envelope the posts routes and agent tools give.
  if (err instanceof PluginHookFailedError) return { status: 500, body: { ...pluginHookFailedBody(err) } };
  return undefined;
}

/**
 * Maps every typed `widgets`/`embed-service` domain error to its HTTP response. Falls through to a
 * generic 500 for anything unrecognized — callers still wrap this in their own try/catch, this
 * function never throws.
 */
export function mapWidgetErrorToResponse({ err, res }: { err: unknown; res: Response }, _optional = {}): void {
  const { status, body } = widgetErrorToResponse({ err }, { reporter: failureReporterOf({ res }), res });
  res.status(status).json(body);
}
