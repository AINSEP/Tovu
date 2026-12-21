import { createHash, randomBytes } from "node:crypto";

/** The serving and capture apps share a site binding. Different sites can both be
 * called "workspace-local", so their links must live in separate stores. */
const pendingBySite = new WeakMap<object, Map<string, PendingHandoff>>();

/** How long a minted link stays usable, and how long the browser's scoped session lives. */
export const SIGN_IN_HANDOFF_TTL_MS = 60_000;
export const SIGN_IN_HANDOFF_SESSION_TTL_MS = 120_000;
/** A few concurrent links at most; the oldest one is dropped past this. */
const MAX_PENDING = 16;

export interface PendingHandoff { readonly workspaceId: string; readonly principalId: string; readonly path: string; readonly expiresAtMs: number }

const digest = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * Mint one one-use link target and return its raw token (only the digest is stored).
 * HTTP callers validate a sign-in path first; trusted server callers (the draft preview resolver)
 * may name any path they have already validated themselves.
 * @complexity O({@link MAX_PENDING}) at worst; O(1) otherwise.
 */
export function mintSignInHandoff({ siteBinding, workspaceId, principalId, path, nowMs = Date.now }: {
  siteBinding: object; workspaceId: string; principalId: string; path: string; nowMs?: () => number;
}, _optional: Record<string, never> = {}): string {
  const pending = pendingBySite.get(siteBinding) ?? new Map<string, PendingHandoff>();
  pendingBySite.set(siteBinding, pending);
  for (const [key, entry] of pending) if (entry.expiresAtMs <= nowMs()) pending.delete(key);
  const oldest = pending.keys().next().value;
  if (pending.size >= MAX_PENDING && oldest !== undefined) pending.delete(oldest);
  const token = randomBytes(32).toString("base64url");
  pending.set(digest(token), { workspaceId, principalId, path, expiresAtMs: nowMs() + SIGN_IN_HANDOFF_TTL_MS });
  return token;
}

/** Consume one token: its entry exactly once, or `undefined` when unknown, used or expired.
 * @complexity O(1).
 */
export function redeemSignInHandoff({ siteBinding, workspaceId, token, nowMs = Date.now }: {
  siteBinding: object; workspaceId: string; token: string; nowMs?: () => number;
}, _optional: Record<string, never> = {}): PendingHandoff | undefined {
  const pending = pendingBySite.get(siteBinding);
  if (!pending) return undefined;
  const key = digest(token);
  const entry = pending.get(key);
  if (entry?.workspaceId !== workspaceId) return undefined;
  pending.delete(key);
  return entry.expiresAtMs <= nowMs() ? undefined : entry;
}
