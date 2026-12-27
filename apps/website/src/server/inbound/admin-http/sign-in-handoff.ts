/**
 * @file Desktop sign-in handoff (RFC 8252 style). The desktop app hands every sign-in link to the
 * user's default browser (owner rule 2026-12-07), and that browser has none of the app session's
 * cookies, so the hosted sign-in routes would refuse it. The app's site tab mints a one-use link here
 * on its own session; opening it in the browser sets a session cookie the browser sends only to that
 * one sign-in path, then redirects there. From that point it is the same flow the web admin uses.
 */
import { respondToApiError } from "#src/server/error-mapping/respond";
import { createHash, randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import {
  isHostedMcpSignInLinkPath, isHostedSignInLinkPath, SIGN_IN_HANDOFF_MINT_PATH, SIGN_IN_HANDOFF_PATH,
} from "@tovu/contracts/hosted-sign-in-links";
import { getAuthedPrincipal } from "./admin-request-auth.js";
import { rejectUnlessSessionCredential } from "./dev-auth.js";

/** How long a minted link stays usable, and how long the browser's scoped session lives. */
export const SIGN_IN_HANDOFF_TTL_MS = 60_000;
export const SIGN_IN_HANDOFF_SESSION_TTL_MS = 120_000;
/** A few concurrent sign-ins at most; the oldest link is dropped past this. */
const MAX_PENDING = 16;

interface PendingHandoff { readonly principalId: string; readonly path: string; readonly expiresAtMs: number }

export interface SignInHandoffPorts {
  /** Mint a session for `principalId` lasting `ttlMs`, with its cookie scoped to `path`. */
  readonly setPathScopedSession: (required: { res: Response; principalId: string; path: string; ttlMs: number }) => Promise<void>;
  readonly nowMs?: () => number;
}

const digest = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * `POST /api/admin/v1/sign-in-handoffs` (behind the admin session gate; mount after it) and the public
 * `GET /api/sign-in-handoff/:token`. Links are in memory, one use, {@link SIGN_IN_HANDOFF_TTL_MS}.
 * @complexity O(1) per request; O({@link MAX_PENDING}) space.
 */
export function registerSignInHandoffRoutes({ app, ports }: { app: Express; ports: SignInHandoffPorts }, _optional: Record<string, never> = {}): void {
  const nowMs = ports.nowMs ?? Date.now;
  const pending = new Map<string, PendingHandoff>();

  app.post(SIGN_IN_HANDOFF_MINT_PATH, (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!rejectUnlessSessionCredential({ res, message: "Sign-in links need a signed-in admin session.", permission: "admin.assistant.use" })) return;
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    if (!isHostedMcpSignInLinkPath({ pathname: path }) && !isHostedSignInLinkPath({ pathname: path })) {
      respondToApiError({ res, code: "VALIDATION_ERROR", message: "This is not a sign-in link." }, { status: 400, details: { field: "path" } });
      return;
    }
    for (const [key, entry] of pending) if (entry.expiresAtMs <= nowMs()) pending.delete(key);
    const oldest = pending.keys().next().value;
    if (pending.size >= MAX_PENDING && oldest !== undefined) pending.delete(oldest);
    const token = randomBytes(32).toString("base64url");
    pending.set(digest(token), { principalId: getAuthedPrincipal(res).id, path, expiresAtMs: nowMs() + SIGN_IN_HANDOFF_TTL_MS });
    res.json({ url: SIGN_IN_HANDOFF_PATH.replace(":token", token) });
  });

  app.get(SIGN_IN_HANDOFF_PATH, async (req: Request, res: Response, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      const key = digest(String(req.params.token ?? ""));
      const entry = pending.get(key);
      pending.delete(key);
      if (!entry || entry.expiresAtMs <= nowMs()) {
        res.status(400).type("text/plain").send("This sign-in link has expired or was already used. Start the sign-in again from Tovu.");
        return;
      }
      await ports.setPathScopedSession({ res, principalId: entry.principalId, path: entry.path, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS });
      res.redirect(302, entry.path);
    } catch (error) { next(error); }
  });
}
