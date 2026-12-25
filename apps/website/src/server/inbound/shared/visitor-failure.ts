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

/** The pinned page owners call reportFault immediately before sendFault. */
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
