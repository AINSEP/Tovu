/**
 * Bounded, process-local visitor admission policy (kept here until Jini publishes the engine).
 * Repeated delivery of (message, attempt) cannot spend twice; explicit Retry uses a new attempt.
 * Cached clients without attemptId retain their legacy message-only key. No reply is persisted.
 * Finished entries expire after ten minutes, capacity eviction can release older keys, and restart
 * or another process has a separate store: this is bounded duplicate suppression, not durable delivery.
 */
export const VISITOR_TURN_DEDUPE_TTL_MS = 10 * 60_000;
export const VISITOR_TURN_IN_FLIGHT_CEILING_MS = 30 * 60_000;
export const VISITOR_TURN_DEDUPE_MAX_ENTRIES = 10_000;
const TURN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export type VisitorTurnAdmission =
  | {
    readonly admitted: true;
    /** Call right before invoking the provider: from here on the turn is kept even if undelivered. */
    providerStarted(): void;
    finish(required: { delivered: boolean }, optional?: Record<string, never>): void;
  }
  | { readonly admitted: false; readonly state: "in-flight" | "finished" };

export interface VisitorTurnDedupePort {
  admit(required: { scope: string; turnId: string | null; attemptId?: string | null }, optional?: Record<string, never>): VisitorTurnAdmission;
  size(): number;
}

interface Entry {
  state: "in-flight" | "finished";
  expiresAtMs: number;
  /** Set by `providerStarted()`; an undelivered finish only releases the turn while this is false. */
  providerStarted: boolean;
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

/** Drops expired entries; then, if still at the cap, the oldest admitted one (Map insertion order). */
function makeRoom({ entries, nowMs, maxEntries }: { entries: Map<string, Entry>; nowMs: number; maxEntries: number }, _optional = {}): void {
  if (entries.size < maxEntries) return;
  for (const [key, entry] of entries) if (entry.expiresAtMs <= nowMs) entries.delete(key);
  while (entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
}

/**
 * Restore main's engine while the locked @jini-ai/chat lacks ./server/turn-dedupe.
 * Keep V2 attempt isolation; move this back to Jini once that public subpath ships.
 */
export function createVisitorTurnDedupe(
  { clock }: { clock: { nowMs(): number } },
  { ttlMs = VISITOR_TURN_DEDUPE_TTL_MS, inFlightCeilingMs = VISITOR_TURN_IN_FLIGHT_CEILING_MS, maxEntries = VISITOR_TURN_DEDUPE_MAX_ENTRIES }:
    { ttlMs?: number; inFlightCeilingMs?: number; maxEntries?: number } = {},
): VisitorTurnDedupePort {
  const entries = new Map<string, Entry>();
  const admitted = { admitted: true as const, providerStarted: () => {}, finish: () => {} };
  return {
    admit({ scope, turnId, attemptId }) {
      if (turnId === null) return admitted;
      // A null attempt tags legacy callers separately from explicit Retry attempts.
      const key = JSON.stringify([scope, turnId, attemptId ?? null]);
      const nowMs = clock.nowMs();
      const existing = entries.get(key);
      if (existing && existing.expiresAtMs > nowMs) return { admitted: false, state: existing.state };
      entries.delete(key);
      makeRoom({ entries, nowMs, maxEntries });
      const entry: Entry = { state: "in-flight", expiresAtMs: nowMs + inFlightCeilingMs, providerStarted: false };
      entries.set(key, entry);
      return {
        admitted: true,
        providerStarted() { entry.providerStarted = true; },
        finish({ delivered }) {
          // Only the first finish counts, and only for this exact entry (it may have been evicted).
          if (entry.state !== "in-flight" || entries.get(key) !== entry) return;
          // Release only when nothing was spent; once the provider ran, keep the turn even undelivered.
          if (!delivered && !entry.providerStarted) { entries.delete(key); return; }
          entry.state = "finished";
          entry.expiresAtMs = clock.nowMs() + ttlMs;
        },
      };
    },
    size: () => entries.size,
  };
}
