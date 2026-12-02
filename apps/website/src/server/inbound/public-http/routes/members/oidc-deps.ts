/** HTTP-only member-login dependencies. No staff cookie or authorization capability crosses here. */
import type { Express, Request, RequestHandler, Response } from "express";
import { nowIso } from "@jini-ai/core/primitives";
import { parse, serialize } from "cookie";
import type { MemberLoginLinkDeps } from "@jini-ai/user-management/member-login/link-service";
import type { OidcLoginDeps, LoginContext } from "@jini-ai/user-management/member-login/oidc-login";
import { MemberLoginError, type MemberLoginOutcomeCode } from "@jini-ai/user-management/server";
import type { LoginProvider } from "@jini-ai/core/contracts/site/user-management-server";
import { resolveMemberSession } from "@jini-ai/user-management/members/access-resolver";
import { type MemberSessionRecord, type MemberRecord } from "@jini-ai/user-management/members/types";
import { toPublicMembersWriteServiceDeps, type MemberPublicRouteDeps } from "./deps.js";
import { captureMemberSignedIn } from "./analytics.js";
import { memberSessionCookie } from "./complete-sign-in.js";
import { memberLoginCallbackUrl } from "@jini-ai/user-management/member-login/oidc-login";
import { resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";
import { MEMBER_SESSION_COOKIE } from "#src/server/inbound/public-http/http/members";

export interface MemberOidcRouteDeps {
  members: MemberPublicRouteDeps;
  protocol: OidcLoginDeps;
  links: MemberLoginLinkDeps;
  /** Fresh bundled admission plus configured credential-card metadata, never secrets. */
  listProviders: (input: { workspaceId: string }) => Promise<readonly LoginProvider[]>;
}

/** Tovu's request-scoped cookies, member-created hook and analytics injected into Jini completion.
 * The request readers are intentional: hooks and counters can change after route registration.
 * Cookie-scope construction stays lazy and independent of authentication so failed callbacks
 * still clear their cookies. readProtocol defers the authentication dependency read until after
 * Jini validates the live context and the unique browser-binding cookie. */
export function memberOidcRequestPorts({ req, deps, cookieName }: { req: Request; deps: MemberOidcRouteDeps; cookieName: string }, _options = {}) {
  return {
    readProtocol: () => deps.protocol,
    callbackUrl: () => memberLoginCallbackUrl({ origin: deps.protocol.origin, workspaceId: deps.members.workspaceId, providerId: memberOidcProviderId({ req }) }),
    readContext: () => memberOidcContext({ req, deps: deps.members }),
    readBrowserBinding: () => uniqueMemberCookie({ req, name: cookieName }) ?? "",
    readLinks: () => ({ ...deps.links, onMemberCreated: toPublicMembersWriteServiceDeps(deps.members, { request: req }).onMemberCreated }),
    readUserAgent: () => req.get("user-agent"), readIp: () => resolveClientIp(req), sessionCookie: memberSessionCookie,
    announce: (result: Parameters<typeof captureMemberSignedIn>[0]['result']) => captureMemberSignedIn({ deps: deps.members, request: req, result, method: "oidc", workspaceId: deps.members.workspaceId }),
  };
}

export const MEMBER_OIDC_BINDING_COOKIE = "__Secure-tovu_member_login_binding";
export const MEMBER_OIDC_PROOF_COOKIE = "__Secure-tovu_member_login_proof";
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax" as const };

/** Reject duplicate names before the shared parser can silently select one. O(h) header bytes.
 * Malformed escapes remain invalid bearer material, as in the existing member-cookie reader.
 */
export function uniqueMemberCookie(required: { req: Pick<Request, "headers">; name: string }, _options = {}): string | undefined {
  const header = required.req.headers.cookie ?? "";
  const matches = header.split(";").filter(part => part.split("=", 1)[0].trim() === required.name);
  if (matches.length > 1) throw new MemberLoginError({ code: "LOGIN_INVALID" });
  return parse(header)[required.name];
}

/** The `Set-Cookie` value, exactly as Express 4's `res.cookie(name, binding,
 *  { ...COOKIE_OPTIONS, path, maxAge: 600000 })` / `res.clearCookie(name, { ...COOKIE_OPTIONS, path })` serialized
 *  it: whole-second `Max-Age` with `Expires` at now + 10 minutes, or an empty value expiring at the epoch.
 * @throws {MemberLoginError} LOGIN_INVALID for a malformed binding. @complexity O(u) callback URL bytes.
 */
export function memberOidcCookieHeader(required: { callbackUrl: string; kind: "callback" | "proof"; binding?: string }, _options = {}): string {
  const path = new URL(required.callbackUrl).pathname;
  const name = required.kind === "callback" ? MEMBER_OIDC_BINDING_COOKIE : MEMBER_OIDC_PROOF_COOKIE;
  const scope = required.kind === "callback" ? path : path.replace(/\/callback$/, "/verify-email");
  if (required.binding === undefined) return serialize(name, "", { ...COOKIE_OPTIONS, path: scope, expires: new Date(1) });
  if (!/^[A-Za-z0-9_-]{43}$/.test(required.binding)) throw new MemberLoginError({ code: "LOGIN_INVALID" });
  return serialize(name, required.binding, { ...COOKIE_OPTIONS, path: scope, expires: new Date(Date.now() + 600000), maxAge: 600 });
}

export type MemberOidcHttpRequest = { req: Request; res: Response };

/** Run the host gates before the raw handler while keeping one Express handler per route. */
export function memberOidcPreflightApp({ app, method, preflight }: {
  app: Express; method: "get" | "post"; preflight: (request: MemberOidcHttpRequest, run: () => unknown) => unknown;
}, _optional = {}): Express {
  const register = (path: string, handler: RequestHandler) =>
    app[method](path, (req, res, next) => preflight({ req, res }, () => handler(req, res, next)));
  return { [method]: register } as unknown as Express;
}

/** Never cache callbacks, continuations, identity lists or their failures. O(1). */
export function memberOidcHeaders({ res }: { res: Response }, _options = {}): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
}

/** Fail closed with a fixed outcome; upstream errors may contain OAuth credentials. O(1).
 * @returns The fixed refusal (status + flat body) for any error; nothing upstream is echoed.
 */
export function memberOidcRefusal({ error }: { error: unknown }, _options = {}): { status: number; body: { error: string; code: string } } {
  const code = error instanceof MemberLoginError ? error.code : "LOGIN_INVALID";
  return { status: code === "LOGIN_UNAVAILABLE" ? 503 : 401, body: { error: "member login failed", code } };
}

/** The person pressed Cancel at the provider (`error=access_denied`): its own page message. */
export class MemberOidcCancelled extends Error {}

/** Start and callback are top-level browser pages, not fetches, so a failure goes back to /signin
 * with one fixed code in the fragment (never the query: no Referer/log copy) for the page script
 * to show in plain words. Same fixed codes as the JSON routes; nothing upstream is echoed. O(1).
 */
export function memberOidcErrorLocation({ error }: { error: unknown }, _options = {}): string {
  let code: MemberLoginOutcomeCode | "LOGIN_CANCELLED" = error instanceof MemberLoginError ? error.code : "LOGIN_INVALID";
  if (error instanceof MemberOidcCancelled) code = "LOGIN_CANCELLED";
  return `/signin#oidcError=${code}`;
}

/** Revalidate the presenting member on every leg. Only this member session can establish a
 * connect intent. A stale (expired/revoked) cookie grants nothing, so it reads as anonymous:
 * refusing it would lock that browser out of Google sign-in after a sign-out elsewhere, and a
 * connect whose session went stale mid-flow still fails, because the sealed ownerKey differs.
 * O(1) indexed reads.
 */
export async function currentOidcMember(required: { req: Pick<Request, "headers">; deps: MemberPublicRouteDeps }, _options = {}):
Promise<{ session: MemberSessionRecord; member: MemberRecord } | null> {
  const { req, deps } = required;
  const token = uniqueMemberCookie({ req, name: MEMBER_SESSION_COOKIE });
  if (token === undefined) return null;
  const session = await resolveMemberSession({ sessions: deps.memberSessionRepo, workspaceId: deps.workspaceId,
    sessionToken: token, nowIso: nowIso({ clock: deps.clock }) });
  if (!session) return null;
  const member = await deps.memberRepo.findById({ workspaceId: deps.workspaceId, id: session.memberId });
  if (!member || (member.status !== "active" && member.status !== "pending")) throw new MemberLoginError({ code: "LOGIN_BLOCKED" });
  if (member.credentialsRevokedAt && session.createdAt < member.credentialsRevokedAt) return null;
  return { session, member };
}

/** Bound the path segment before any provider lookup or cookie-scope computation. O(1). */
export function memberOidcProviderId({ req }: { req: Pick<Request, "params"> }, _options = {}): string {
  const providerId = req.params.providerId;
  if (typeof providerId !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(providerId)) throw new MemberLoginError({ code: "LOGIN_INVALID" });
  return providerId;
}

/** Resolve server-controlled workspace and live member intent, never query/body claims. O(1). */
export async function memberOidcContext(required: { req: Request; deps: MemberPublicRouteDeps }, _options = {}): Promise<LoginContext> {
  const providerId = memberOidcProviderId(required);
  const current = await currentOidcMember(required);
  return { workspaceId: required.deps.workspaceId, providerId,
    ...(current ? { connectMemberId: current.member.id } : {}) };
}
