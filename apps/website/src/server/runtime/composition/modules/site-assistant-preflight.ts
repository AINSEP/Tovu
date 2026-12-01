import type { Request, Response } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import type { ProviderProtocol } from "@jini-ai/agent-runtime/providers/tool-turn";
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

type SiteAssistantPreflight =
  | { ok: false }
  | { ok: true; message: string; priorTurns: SiteAssistantHistoryTurn[]; provider: SiteAssistantProviderConfig; turnId: string | null; wireIds: { threadId: string; runId: string } | undefined };

type MessageGuardResult =
  | { ok: false }
  | { ok: true; message: string; priorTurns: SiteAssistantHistoryTurn[]; turnId: string | null; wireIds: { threadId: string; runId: string } | undefined };

/**
 * The visibility, shape, and budget gates: is the workspace's public assistant on at all, is
 * `message` a usable non-empty string within bounds, and is this IP still under its rate-limit
 * window. Each one can end the request on its own before anything downstream (mode, credentials)
 * is even looked at.
 */
async function guardMessageAndRateLimit(req: Request, res: Response, deps: RouteDeps, reportError: SiteAssistantErrorReporter, wire: VisitorChatWire): Promise<MessageGuardResult> {
  // `public-assistant-settings.ts`'s file header spells out the contract this line exists to
  // satisfy: "publicEnabled: false means the public page ships NO assistant bundle and exposes NO
  // assistant endpoint... registers the visitor-facing assistant route(s) conditionally, or has
  // them 404 when off." Checked first, before parsing anything else in the request, so a disabled
  // workspace is indistinguishable from this route never having been registered at all — never a
  // 503/403 that would confirm the feature exists but is off.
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
  // read `body.error` off a normal failed `fetch()` the same way it already does for 4xx/5xx.
  const rateLimitResult = await deps.siteAssistantRateLimiter.check({ key: resolveClientIp(req) });
  if (!rateLimitResult.allowed) {
    res.setHeader("Retry-After", String(rateLimitResult.retryAfterSeconds));
    respondPublicError({ res, status: 429, reportError, code: "RATE_LIMIT_EXCEEDED",
      diagnostic: "too many messages from this address — please wait before trying again",
      details: { retryAfterSeconds: rateLimitResult.retryAfterSeconds },
    });
    return { ok: false };
  }

  return { ok: true, message, priorTurns, turnId: input.turnId, wireIds: input.wireIds };
}

/** `res.status(503).json(...)`, in the one shape the site-chat widget's transport already reads off
 *  a failed `fetch()` (`site-assistant-transport.ts` reads `body.error`). Always returns `null` so
 *  each caller below is a single `return respondUnavailable(...)`. */
function respondUnavailable(
  { res, reportError, code, error }: { res: Response; reportError: SiteAssistantErrorReporter; code: string; error: unknown },
  _optional = {},
): null {
  respondPublicError({ res, status: 503, reportError, code, diagnostic: error });
  return null;
}

/** Keep JSON errors in the widget's existing body.error contract, with a stable code and lookup id. */
export function respondPublicError(
  { res, status, reportError, code, diagnostic, details }: {
    res: Response; status: number; reportError: SiteAssistantErrorReporter; code: string;
    diagnostic: unknown; details?: { retryAfterSeconds: number };
  },
  _options = {},
): void {
  const { message, ...metadata } = reportError({ code, diagnostic });
  res.status(status).json({ error: message, ...metadata, ...(details ? { details } : {}) });
}

/** Readiness validates the saved key, provider and model before any stream opens. */
async function resolveProviderConfigOrRespond(
  { res, deps, env, reportError }: {
    res: Response; deps: RouteDeps; env: NodeJS.ProcessEnv; reportError: SiteAssistantErrorReporter;
  },
  _optional = {},
): Promise<SiteAssistantProviderConfig | null> {
  let credentialFailure: unknown;
  const availability = await resolvePublicAssistantAvailability({
    repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer, workspaceId: deps.workspaceId,
  }, { onCredentialFailure: ({ error }) => { credentialFailure = error; } });
  if (!availability.ready) return respondUnavailable({ res, reportError, code: availability.code, error: credentialFailure ?? availability.error });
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
  return { baseUrl: protocol === "google" ? env.TOVU_SITE_ASSISTANT_BASE_URL?.trim() || undefined : undefined };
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
  const guard = await guardMessageAndRateLimit(req, res, deps, reportError, wire);
  if (!guard.ok) return { ok: false };

  const provider = await resolveProviderConfigOrRespond({ res, deps, env, reportError });
  if (!provider) return { ok: false };

  return { ok: true, message: guard.message, priorTurns: guard.priorTurns, provider, turnId: guard.turnId, wireIds: guard.wireIds };
}

