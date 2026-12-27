import { respondToApiError } from "#src/server/error-mapping/respond";
import type { Request, Response } from "express";
import { createFormsAdmissionMiddleware } from "./forms-admission.js";
import { captureVisitorEvent, visitorAnalyticsProvenance } from "@jini-ai/analytics/site/visitor-analytics";
import { FormSubmissionValidationError, FormSchemaChangedError, FormAttachmentSpaceError, FormRateLimitExceededError, FormDefinitionNotFoundError, FormSubmissionTooFastError, type SubmissionAttempts } from "@jini-ai/cms/forms";
import type { VisitorAnalyticsDeps } from "@jini-ai/analytics/site/contracts";
import { parseFormMultipartMiddleware } from "./forms-multipart.js";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import express, { type Express } from "express";
import { createFormSubmitHandler, type CreateFormSubmitHandlerRequired } from "@jini-ai/cms/forms/express";
import { submitForm, type SubmitFormDeps } from "#src/features/forms/index";
import { siteRelativeTargetReason } from "@jini-ai/cms/redirects";
import { resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";
import { isHttpsRequest } from "../../../../../platform/express/public-origin.js";
import { clearFormSubmissionResultQueryParams, encodeFormSubmissionResultQuery } from "@jini-ai/cms/forms/result-query";
import { encodeFormFlashCookieValue } from "@jini-ai/cms/forms/result-flash";
import { recordHttpFailure } from "../../../shared/failure-recording.js";
import { markTerminalResponse } from "../../../shared/request-admissions.js";
import { writeVisitorFailure } from "../../../shared/visitor-failure.js";
import { FORM_SUBMIT_FAILURE } from "../../http/site/form-feedback-policy.js";
import { FORM_FLASH_COOKIE_NAME, FORM_RESULT_QUERY_KEYS } from "../../http/site/form-wire-policy.js";

/**
 * @file Public submission route for `forms` (SPEC-010 `FORMS_POST_SUBMIT`, REQ-05).
 *
 * Mirrors `routes/site/analytics-ingest.ts`'s public-route shape: no session required, registered
 * before the site `/:slug` catch-all (see `apps/website/src/server/runtime/composition/app.ts`'s wiring). Reuses `resolveClientIp`
 * (`core/rate-limit/rate-limit.ts`) rather than re-deriving IP resolution — all real validation
 * happens inside `submitForm` (C-008); this file owns only the HTTP boundary.
 *
 * A native `<form>` POST navigates the browser to whatever this route returns — the ORIGINAL bug
 * here (2026-08-31 fix) was that every branch replied with raw JSON, which a JS-disabled visitor saw
 * as a literal `{"status":"accepted"}` screen instead of their page. `wantsHtmlResponse` splits the
 * two audiences this endpoint actually has by content negotiation: a fetch/XHR/API caller (this
 * file's own existing tests, none of which set an `Accept` header, land here) keeps the untouched
 * JSON contract; a real browser form submission (`Accept: text/html,...`) gets a Post/Redirect/Get
 * 303 back to the page that hosted the form, with the outcome threaded through the query string via
 * {@link encodeFormSubmissionResultQuery} — `routes/site/pages.ts` decodes and splices it back into
 * that page (`http/site/render.ts`'s `injectFormSubmissionResultIntoHtml`) on the way back down.
 *
 * A validation failure ALSO sets the `tovu_form_flash` cookie ({@link setFormFlashCookieForValidationFailure})
 * so the OTHER fields the visitor already typed survive that same round trip instead of coming back
 * wiped (2026-08-31 fix) — see `http/site/form-render.ts`'s "Validation flash cookie" section for why
 * this travels via a cookie rather than the query string.
 */

interface RegisterFormsSubmitRouteDeps extends VisitorAnalyticsDeps<Request> {
  workspaceId: string;
  submitForm: SubmitFormDeps;
  formSubmissionAttempts?: SubmissionAttempts;
}

/** Registers `POST /forms/:slug/submit`. Must be registered BEFORE the site `/:slug` catch-all.
 *
 * `express.urlencoded` is mounted on THIS route's own POST registration (not a global `app.ts`
 * mount — same scoping precedent as `template-preview.ts`'s `POST` handler) because a real,
 * JavaScript-disabled `<form method="post">` — the exact case this file's Post/Redirect/Get fix
 * exists for — always encodes its body as `application/x-www-form-urlencoded`, which `app.ts`'s
 * blanket `express.json()` cannot parse; without this, every field on a genuine browser submission
 * would silently arrive as missing, failing REQUIRED-field validation on every real, non-JS
 * submission regardless of the redirect fix. A `fetch`/JSON caller (every pre-existing test in this
 * file) is unaffected — Express dispatches to whichever parser matches the request's actual
 * `Content-Type`, so mounting both here is additive, never a double-parse of the same request. */
export function registerFormsSubmitRoute({ app, deps }: { app: Express; deps: RegisterFormsSubmitRouteDeps }, _optional: Record<string, never> = {}): void {
  const resultDeps: Omit<CreateFormSubmitHandlerRequired, "submit"> = {
    workspaceId: deps.workspaceId,
    definitionRepo: deps.submitForm.definitionRepo,
    resolveClientIp,
    isHttpsRequest,
    resultCodec: {
      encodeResultQuery: result => encodeFormSubmissionResultQuery({ result, keys: FORM_RESULT_QUERY_KEYS }),
      clearResultQueryParams: params => clearFormSubmissionResultQueryParams({ params, keys: FORM_RESULT_QUERY_KEYS }),
      encodeFlashCookie: payload => encodeFormFlashCookieValue({ payload }),
      flashCookieName: FORM_FLASH_COOKIE_NAME,
    },
    targetRefusalReason: target => siteRelativeTargetReason({ target, reservedSegments: RESERVED_SEGMENTS }, {}),
  };
  const admission = createFormsAdmissionMiddleware({ workspaceId: deps.workspaceId, clock: deps.submitForm.clock }, {
    // Refuse before parsing, while retaining the same safe native-form result negotiation.
    onHtmlRefusal: ({ request, response, retryAfterSeconds }) => createFormSubmitHandler({
      ...resultDeps,
      submit: async () => { throw new FormRateLimitExceededError({ message: `Too many form requests. Wait ${retryAfterSeconds} seconds, then send the form again.`, retryAfterSeconds }); },
    }, {})(request, response),
  });
  app.post("/forms/:slug/submit", admission,
    express.urlencoded({ extended: false, limit: "1mb", parameterLimit: 2002 }),
    express.raw({ type: "multipart/form-data", limit: "12mb" }), parseFormMultipartMiddleware,
    (req, res, next) => handleFormSubmit({ req, res, deps, resultDeps }).catch(next));
}

async function handleFormSubmit(
  { req, res, deps, resultDeps }: {
    req: Request; res: Response; deps: RegisterFormsSubmitRouteDeps;
    resultDeps: Omit<CreateFormSubmitHandlerRequired, "submit">;
  },
  _optional = {},
): Promise<void> {
  let unexpected: { error: unknown } | undefined;
  const handler = createFormSubmitHandler({
    ...resultDeps,
    submit: async ({ input }) => {
      try {
        const analyticsProvenance = await visitorAnalyticsProvenance({ deps, request: req });
        return await submitForm({ deps: deps.submitForm, input }, { analyticsProvenance, attempts: deps.formSubmissionAttempts });
      } catch (error) {
        // Bot screening is an expected refusal, outside conversion analytics.
        if (!(error instanceof FormSubmissionTooFastError)) {
          const properties = formFailureProperties({ error });
          if (properties.reason === "internal") unexpected = { error };
          void captureVisitorEvent({ deps, request: req, name: "form_submit_failed", properties });
        }
        throw error;
      }
    },
  });
  try { await handler(req, formSubmitResponse({ res, unexpected: () => unexpected })); }
  catch (error) {
    if (!unexpected || !Object.is(error, unexpected.error)) throw error;
    sendFormSubmitFailure({ req, res, error });
  }
}

/** The pinned mapper has no unexpected-error hook. Intercept only its terminal write for an
 * unexpected submit failure so typed refusals still use the package's flash and retry pages.
 * The facade is request-local and leaves Express's response methods and middleware intact.
 */
export function formSubmitResponse(
  { res, unexpected }: { res: Response; unexpected: () => { error: unknown } | undefined },
  _optional = {},
): Response {
  return new Proxy(res, { get(target, key) {
    const failure = unexpected();
    if (failure && (key === "status" || key === "redirect")) return () => { throw failure.error; };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

function sendFormSubmitFailure({ req, res, error }: { req: Request; res: Response; error: unknown }, _optional = {}): void {
  const { errorId } = recordHttpFailure({ req, res, error, operation: "forms.submit" });
  if ((req.get("accept") ?? "").includes("text/html")) {
    writeVisitorFailure({ res, errorId }, FORM_SUBMIT_FAILURE);
    return;
  }
  markTerminalResponse({ res }, { errorId });
  res.set("Cache-Control", "no-store");
  respondToApiError({ res, code: "INTERNAL_ERROR", message: `${FORM_SUBMIT_FAILURE.message} ${FORM_SUBMIT_FAILURE.action} ${errorId}` },
    { status: 500, details: { errorId } });
}

/** Keep refusal reasons bounded; field names, answers, slugs and exception messages stay local.
 * @complexity O(1). */
function formFailureProperties({ error }: { error: unknown }, _optional = {}): Record<string, string | number> {
  if (error instanceof FormSubmissionValidationError) return { reason: "validation", invalidFieldCount: error.fieldErrors.length };
  if (error instanceof FormSchemaChangedError) return { reason: "schema_changed", invalidFieldCount: 0 };
  if (error instanceof FormAttachmentSpaceError) return { reason: "attachment_space", invalidFieldCount: 0 };
  if (error instanceof FormRateLimitExceededError) return { reason: "rate_limited", invalidFieldCount: 0 };
  if (error instanceof FormDefinitionNotFoundError) return { reason: "unavailable", invalidFieldCount: 0 };
  return { reason: "internal", invalidFieldCount: 0 };
}
