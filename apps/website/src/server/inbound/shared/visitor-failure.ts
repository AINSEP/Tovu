import type { Request, Response } from "express";
import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { escapeHtml } from "@jini-ai/core/text";
import { recordHttpFailure } from "./failure-recording.js";
import { markTerminalResponse } from "./request-admissions.js";

/** The same visitor document also serves pinned page adapters that split projection from writing. */
export function visitorFailureHtml(
  { errorId }: { errorId: string },
  { message = "The site could not open this page.", action = "Reload this page. If the problem continues, report this error ID." }: { message?: string; action?: string } = {},
): string {
  const reference = /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(errorId) ? errorId : UNAVAILABLE_ERROR_ID;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page unavailable</title></head><body><main><h1>${escapeHtml({ text: message })}</h1><p>${escapeHtml({ text: action })}</p><p>${reference}</p></main></body></html>`;
}

export function sendVisitorFailureHtml(
  { res, html }: { res: Response; html: string },
  { errorId }: { errorId?: string } = {},
): void {
  if (errorId !== undefined) markTerminalResponse({ res }, { errorId });
  if (res.headersSent) { res.destroy(); return; }
  // Account pages set their private cache policy before session lookup can fail.
  const cacheControl = res.getHeader("Cache-Control") === "private, no-store" ? "private, no-store" : "no-store";
  res.status(500).set("Cache-Control", cacheControl).type("html").send(html);
}

export function writeVisitorFailure(
  { res, errorId }: { res: Response; errorId: string },
  options: Parameters<typeof visitorFailureHtml>[1] = {},
): void {
  sendVisitorFailureHtml({ res, html: visitorFailureHtml({ errorId }, options) }, { errorId });
}

/**
 * Both site routes record unexpected render faults before sending a generic 500. `GET /`'s catch used to be a literal bare `catch {}` and
 * `GET /:slug`'s discarded everything that was not a `PostNotFoundError`, so a site could 500 on
 * `/` and `/pricing` at once with no record anywhere of what had actually failed. `products.ts`'s
 * own file header records what that cost in practice: a missing `presentation_settings` row 500ed
 * one public route for as long as it did precisely because the catch that absorbed it said nothing,
 * while the sibling route silently degraded past the same missing row.
 *
 * REPORTING, not rethrowing, is the fix here, and the difference is not cosmetic:
 *  - Express 4 (this app's version) does not forward a rejected `async` handler to its error
 *    middleware — that is Express 5 behaviour. A `throw` from these catches escapes as an unhandled
 *    rejection, which Node terminates the process for by default, so rethrowing would trade one
 *    broken URL for every URL on the site, including the ones rendering perfectly.
 *  - The 500 really is per-request-recoverable: nothing in this render path is cached between
 *    requests (theme, settings, menus, widgets and content are all re-resolved per request), so a
 *    fault on one render implies nothing about the next one. Failing the process closed would be
 *    strictly worse than failing this response closed.
 * Only the diagnosis was ever missing, so the diagnosis is all this adds — the visitor-facing body
 * stays opaque and gives an error ID: an internal message or stack must not reach an anonymous visitor.
 *
 * The shared HTTP failure recorder now owns the reporting previously handled by the local logger.
 *
 * Give the recorder a fixed operation label derived from the route PATTERN,
 *   never a raw request URL. The only request-derived value any caller passes is `GET /:slug`'s
 *   `slug`, which `resolveRequestedSlug` has already matched against `/^[a-z0-9-]+$/`, so it can
 *   carry neither unbounded log volume nor a newline.
 * Give reportFault whatever the catch received, passed through unchanged so the stack survives.
 * The pinned page owners call reportFault immediately before sendFault.
 */
export function visitorRenderFailure(
  { req, res, operation }: { req: Request; res: Response; operation: string },
  { message }: { message?: string } = {},
): { reportFault: (error: unknown) => void; sendFault: () => void } {
  let errorId = UNAVAILABLE_ERROR_ID;
  return {
    reportFault(error) { ({ errorId } = recordHttpFailure({ req, res, error, operation })); },
    sendFault() { writeVisitorFailure({ res, errorId }, { message }); },
  };
}
