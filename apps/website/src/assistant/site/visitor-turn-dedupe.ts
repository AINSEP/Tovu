import { createTurnDedupe } from "@jini-ai/chat/server/turn-dedupe";

/**
 * Visitor admission policy over Jini's bounded, process-local admission engine.
 * Repeated delivery of (message, attempt) cannot spend twice; explicit Retry uses a new attempt.
 * Cached clients without attemptId retain their legacy message-only key. No reply is persisted.
 * Finished entries expire after ten minutes, capacity eviction can release older keys, and restart
 * or another process has a separate store: this is bounded duplicate suppression, not durable delivery.
 */
export const VISITOR_TURN_DEDUPE_TTL_MS = 10 * 60_000;
export const VISITOR_TURN_IN_FLIGHT_CEILING_MS = 30 * 60_000;
export const VISITOR_TURN_DEDUPE_MAX_ENTRIES = 10_000;
const TURN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export type VisitorTurnAdmission = ReturnType<ReturnType<typeof createTurnDedupe>["admit"]>;

export interface VisitorTurnDedupePort {
  admit(required: { scope: string; turnId: string | null; attemptId?: string | null }, optional?: Record<string, never>): VisitorTurnAdmission;
  size(): number;
}

/** Opaque, bounded visitor IDs are correlators, never authority. Malformed IDs keep legacy behavior. */
export function readVisitorTurnId({ body }: { body: unknown }, _optional: Record<string, never> = {}): string | null {
  const raw = body && typeof body === "object" ? (body as { turnId?: unknown }).turnId : undefined;
  return typeof raw === "string" && TURN_ID_PATTERN.test(raw) ? raw : null;
}

/** Both wire formats accept the same bounded attempt identity. */
export function readVisitorAttemptId({ body }: { body: unknown }, _optional: Record<string, never> = {}): string | null {
  const raw = body && typeof body === "object" ? (body as { attemptId?: unknown }).attemptId : undefined;
  return readVisitorTurnId({ body: { turnId: raw } });
}

/** Site/caller scope and wire compatibility remain here; Jini owns storage and provider semantics. */
export function createVisitorTurnDedupe(
  { clock }: { clock: { nowMs(): number } },
  { ttlMs = VISITOR_TURN_DEDUPE_TTL_MS, inFlightCeilingMs = VISITOR_TURN_IN_FLIGHT_CEILING_MS, maxEntries = VISITOR_TURN_DEDUPE_MAX_ENTRIES }:
    { ttlMs?: number; inFlightCeilingMs?: number; maxEntries?: number } = {},
): VisitorTurnDedupePort {
  const engine = createTurnDedupe({ clock }, { ttlMs, inFlightCeilingMs, maxEntries });
  return {
    admit({ scope, turnId, attemptId }) {
      // Tag both namespaces so an old message-only key cannot collide with an attempt-scoped key.
      const attemptScope = JSON.stringify([scope, attemptId ?? null]);
      const request = { scope: attemptScope, turnId, attemptId: attemptId ?? "legacy-attempt" };
      return engine.admit(request);
    },
    size: () => engine.size(),
  };
}
