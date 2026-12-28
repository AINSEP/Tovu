import { respondToApiError } from "#src/server/error-mapping/respond";
import { markTerminalResponse } from "#src/server/inbound/shared/request-admissions";
import type { Request, Response } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import type { ProviderProtocol } from "@jini-ai/agent-runtime/providers/tool-turn";
import { siteAssistantEndpointOverride } from "#plugin-adapters/site-assistant";
import { resolveBoundedHistory, isPublicAssistantEnabled, resolvePublicAssistantAvailability, type SiteAssistantErrorReporter, type SiteAssistantHistoryTurn } from "#src/assistant/index";
import { resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";
import { readVisitorTurnId } from "#src/assistant/site/visitor-turn-dedupe";
import { readVisitorChatInput, type VisitorChatWire } from "./site-assistant-ag-ui.js";

/** Bounds a single visitor message. Long enough for a real question, short enough that the prompt
 *  cost of one request cannot be driven up arbitrarily by an anonymous caller. */
const MAX_MESSAGE_CHARS = 2000;
/** Everything the turn below needs to reach the RIGHT provider: which protocol adapter runs, the
 *  key that pays for it, where it dials, and what model it asks for. Resolved as one unit so no
 *  caller can pick a provider from one source and a model or endpoint from another. */
export interface SiteAssistantProviderConfig {
  readonly protocol: ProviderProtocol;
  readonly apiKey: string;
  readonly baseUrl: string | undefined;
  readonly model: string;
}

type MessageGuardResult =
  | { ok: false }
  | { ok: true; message: string; priorTurns: SiteAssistantHistoryTurn[]; turnId: string | null; attemptId: string | null; wireIds: { threadId: string; runId: string } | undefined; pageSlug: string | null };

type SiteAssistantPreflight = { ok: false } | (Extract<MessageGuardResult, { ok: true }> & { provider: SiteAssistantProviderConfig });

/**
 * The visibility, shape, and budget gates: is the workspace's public assistant on at all, is
 * `message` a usable non-empty string within bounds, and is this IP still under its rate-limit
 * window. Each one can end the request on its own before anything downstream (mode, credentials)
 * is even looked at.
 */
async function guardMessageAndRateLimit(
  { req, res, deps, reportError, wire }: { req: Request; res: Response; deps: RouteDeps; reportError: SiteAssistantErrorReporter; wire: VisitorChatWire },
  _optional = {},
): Promise<MessageGuardResult> {
  // A disabled workspace returns 404 before inspecting the request, as if the route were absent.
  const enabled = await isPublicAssistantEnabled(
    { settingsRepo: deps.settingsRepo, getEffective: deps.getEffective },
    { workspaceId: deps.workspaceId }
  );
  if (!enabled) {
    respondPublicError({ res, status: 404, reportError, code: "ASSISTANT_DISABLED", diagnostic: "site assistant is disabled" });
    return { ok: false };
  }

  // Both wires normalize here, so the legacy body and an AG-UI `RunAgentInput` pass the same
  // shape, length, rate-limit and dedupe gates in the same order.
  const input = readVisitorChatInput({ body: req.body, wire, readTurnId: readVisitorTurnId, maxMessageChars: MAX_MESSAGE_CHARS });
  if (!input.ok) {
    respondPublicError({ res, status: input.status, reportError, code: input.code, diagnostic: input.diagnostic });
    return { ok: false };
  }
  const { message } = input;
  // SPEC-046 REQ-3: `body.history` is client-supplied and untrusted — it can be forged, so it
  // is bounded and fail-soft (malformed shapes degrade to less context, never a 4xx) rather
  // than validated-and-rejected the way `message` above is. See `assistant/site/history.ts`'s
  // own doc for why that asymmetry is correct: `message` is the live turn the visitor is
  // actively sending; `history` is passive background context they did not just author.
  const priorTurns = resolveBoundedHistory({ rawHistory: input.rawHistory });

  // SPEC-046 REQ-7: checked before any mode/config branch below, so a caller already over
  // budget never reaches the provider call (or its 501/503 config-error branches either) —
  // the 429 is the cheapest possible response to an excess request. A clean JSON error here
  // (not an SSE frame — `beginStream` has not run yet) is what lets the widget's transport
  // decode it off a normal failed `fetch()` the same way it already does for 4xx/5xx.
  const rateLimitResult = await deps.siteAssistantRateLimiter.check({ key: resolveClientIp(req) });
  if (!rateLimitResult.allowed) {
    res.setHeader("Retry-After", String(rateLimitResult.retryAfterSeconds));
    respondPublicError({ res, status: 429, reportError, code: "RATE_LIMIT_EXCEEDED",
      diagnostic: "too many messages from this address — please wait before trying again",
      details: { retryAfterSeconds: rateLimitResult.retryAfterSeconds },
    });
    return { ok: false };
  }

  return { ok: true, message, priorTurns, turnId: input.turnId, attemptId: input.attemptId, wireIds: input.wireIds, pageSlug: input.pageSlug ?? null };
}

/** The visitor's JSON error: the shared envelope with a stable code; the lookup id is `details.errorId`. */
export function respondPublicError(
  { res, status, reportError, code, diagnostic, details, credentialFailure }: {
    res: Response; status: number; reportError: SiteAssistantErrorReporter; code: string;
    diagnostic: unknown; credentialFailure?: true; details?: { retryAfterSeconds: number };
  },
  _options = {},
): void {
  const failure = reportError({ code, diagnostic, ...(credentialFailure ? { credentialFailure } : {}) });
  markTerminalResponse({ res }, { errorId: failure.errorId });
  respondToApiError({ res, code: failure.code, message: failure.message }, { status, details: { errorId: failure.errorId, ...details } });
}

/** Readiness validates the saved key, provider and model before any stream opens. */
async function resolveProviderConfigOrRespond(
  { res, deps, env, reportError }: {
    res: Response; deps: RouteDeps; env: NodeJS.ProcessEnv; reportError: SiteAssistantErrorReporter;
  },
  _optional = {},
): Promise<SiteAssistantProviderConfig | null> {
  let credentialFailure: { error: unknown } | undefined;
  const availability = await resolvePublicAssistantAvailability({
    repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer, workspaceId: deps.workspaceId,
  }, { onCredentialFailure: failure => { credentialFailure = failure; } });
  if (!availability.ready) {
    respondPublicError({ res, status: 503, reportError, code: availability.code,
      ...(credentialFailure ? { credentialFailure: true, diagnostic: credentialFailure.error } : { diagnostic: availability.error }) });
    return null;
  }
  const { credential, protocol, model } = availability;
  // Only a saved Google key may use the existing deployment endpoint override.
  const { baseUrl: envBaseUrl } = siteAssistantEnvFallbacks({ env, protocol });
  return { protocol, apiKey: credential.apiKey, model, baseUrl: credential.baseUrl?.trim() || envBaseUrl || undefined };
}

interface SiteAssistantEnvFallbacks {
  readonly baseUrl: string | undefined;
}

/** Keep the documented Google endpoint override; keys and models must come from saved credentials. */
export function siteAssistantEnvFallbacks({ env, protocol }: { env: NodeJS.ProcessEnv; protocol: ProviderProtocol }, _optional: Record<string, never> = {}): SiteAssistantEnvFallbacks {
  return { baseUrl: siteAssistantEndpointOverride({ env, protocol }) };
}

/**
 * Every gate `handleChat` must clear before it is allowed to call the model, run once and in a
 * fixed order, each one still able to end the request on its own (a disabled workspace, a bad
 * message, an over-budget IP, or no configured key). Consolidated into one function so
 * `handleChat` itself is a single `if (!preflight.ok) return;` rather than one `if` per gate —
 * the gates themselves are unchanged, only where they live.
 */
export async function runSiteAssistantPreflight(
  { req, res, deps, env, reportError, wire }: {
    req: Request; res: Response; deps: RouteDeps; env: NodeJS.ProcessEnv;
    reportError: SiteAssistantErrorReporter; wire: VisitorChatWire;
  },
  _optional: Record<string, never> = {},
): Promise<SiteAssistantPreflight> {
  const guard = await guardMessageAndRateLimit({ req, res, deps, reportError, wire });
  if (!guard.ok) return guard;

  const provider = await resolveProviderConfigOrRespond({ res, deps, env, reportError });
  if (!provider) return { ok: false };

  return { ...guard, provider };
}

