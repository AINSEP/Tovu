/**
 * @file Desktop sign-in handoff (RFC 8252 style). The desktop app hands every sign-in link to the
 * user's default browser (owner rule 2026-12-07), and that browser has none of the app session's
 * cookies, so the hosted sign-in routes would refuse it. The app's site tab mints a one-use link here
 * on its own session; opening it in the browser sets a session cookie the browser sends only to that
 * one sign-in path, then redirects there. From that point it is the same flow the web admin uses.
 *
 * The draft preview reuses the same one-use, path-scoped handoff (`sign-in-handoff-store.ts`): a
 * capture browser has no admin session either, and the token is bound to exactly that entry's path.
 */
import type { Express, Request, Response } from "express";
import {
  isHostedMcpSignInLinkPath, isHostedSignInLinkPath, SIGN_IN_HANDOFF_MINT_PATH, SIGN_IN_HANDOFF_PATH,
} from "@tovu/contracts/hosted-sign-in-links";
import { getAuthedPrincipal } from "./admin-request-auth.js";
import { rejectUnlessSessionCredential } from "./dev-auth.js";
import { mintSignInHandoff, redeemSignInHandoff, SIGN_IN_HANDOFF_SESSION_TTL_MS } from "./sign-in-handoff-store.js";

export interface SignInHandoffPorts {
  /** The site this app answers for. Links are keyed by it, so one site's token never opens another's session. */
  readonly siteBinding: object;
  readonly workspaceId: string;
  /** Mint a session for `principalId` lasting `ttlMs`, with its cookie scoped to `path`. */
  readonly setPathScopedSession: (required: { res: Response; principalId: string; path: string; ttlMs: number }) => Promise<void>;
  readonly nowMs?: () => number;
}

/**
 * `POST /api/admin/v1/sign-in-handoffs` (behind the admin session gate; mount after it) and the public
 * `GET /api/sign-in-handoff/:token`. Links are in memory, one use, `SIGN_IN_HANDOFF_TTL_MS`.
 * @complexity O(1) per request; O(MAX_PENDING) space per workspace.
 */
export function registerSignInHandoffRoutes({ app, ports }: { app: Express; ports: SignInHandoffPorts }, _optional: Record<string, never> = {}): void {
  const nowMs = ports.nowMs ?? Date.now;

  app.post(SIGN_IN_HANDOFF_MINT_PATH, (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!rejectUnlessSessionCredential({ res, message: "Sign-in links need a signed-in admin session.", permission: "admin.assistant.use" })) return;
    const path = typeof req.body?.path === "string" ? req.body.path : "";
    if (!isHostedMcpSignInLinkPath({ pathname: path }) && !isHostedSignInLinkPath({ pathname: path })) {
      res.status(400).json({ error: "This is not a sign-in link.", code: "VALIDATION_ERROR", details: { field: "path" } });
      return;
    }
    const token = mintSignInHandoff({ siteBinding: ports.siteBinding, workspaceId: ports.workspaceId, principalId: getAuthedPrincipal(res).id, path, nowMs });
    res.json({ url: SIGN_IN_HANDOFF_PATH.replace(":token", token) });
  });

  app.get(SIGN_IN_HANDOFF_PATH, async (req: Request, res: Response, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const entry = redeemSignInHandoff({ siteBinding: ports.siteBinding, workspaceId: ports.workspaceId, token: String(req.params.token ?? ""), nowMs });
    if (!entry) {
      res.status(400).type("text/plain").send("This sign-in link has expired or was already used. Start the sign-in again from Tovu.");
      return;
    }
    try {
      await ports.setPathScopedSession({ res, principalId: entry.principalId, path: entry.path, ttlMs: SIGN_IN_HANDOFF_SESSION_TTL_MS });
      res.redirect(302, entry.path);
    } catch (error) { next(error); }
  });
}
