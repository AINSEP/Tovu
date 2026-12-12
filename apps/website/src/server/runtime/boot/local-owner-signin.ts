/** CMS local-launch admission. Reuses listener/deployment policy and Jini token comparison. */
import { timingSafeEqual } from "node:crypto";
import { timingSafeTokenMatch } from "@jini-ai/core";
import { isLoopbackHost, resolveBindHost } from "@jini-ai/devops/local-dev";
import { ValidationError } from "../../../platform/site-dir/index.js";
import { detectDeploymentSignals } from "./boot-readiness-warnings.js";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";

export interface LocalOwnerSignInPolicy {
  enabled: boolean;
  warning?: string;
  /** Proof from the owning Electron partition, independent of the current mode. */
  acceptsCapability?: (required: { capability: string | undefined }) => boolean;
  /**
   * True only for an accepted desktop launch (capability, launcher parent, deployment, listener and
   * origin all verified). Routines run their scheduler only then; env presence alone never counts.
   */
  routineDesktopEligible: boolean;
}

/** Resolve the launcher opt-in once per boot; unsafe configuration stays disabled. @complexity O(1). */
export function resolveLocalOwnerSignIn(
  { env }: { env: Readonly<Record<string, string | undefined>> },
  { pathExists, parentPid = process.ppid }: { pathExists?: (path: string) => boolean; parentPid?: number } = {},
): LocalOwnerSignInPolicy {
  const { capability, desktopLaunch, desktop } = classifyLocalOwnerLaunch({ env });
  if (!desktopLaunch && env.TOVU_DEV_OWNER_SIGNIN !== "1") return { enabled: false, routineDesktopEligible: false };
  const deny = ({ reason }: { reason: string }): LocalOwnerSignInPolicy => ({ enabled: false, routineDesktopEligible: false,
    warning: `[local-owner-signin] WARNING: ${desktopLaunch ? "TOVU_DESKTOP_OWNER_SIGNIN" : "TOVU_DEV_OWNER_SIGNIN"} is disabled: ${reason}. Local owner sign-in requires a loopback dev launcher; deployed sites keep per-site accounts.` });
  const launchRefusal = localLaunchEnvironmentRefusal({ env, desktopLaunch, desktop, parentPid });
  if (launchRefusal) return deny({ reason: launchRefusal });
  const deploymentRefusal = localDeploymentRefusal({ env, desktop, pathExists });
  if (deploymentRefusal) return deny({ reason: deploymentRefusal });
  const listenerRefusal = localLauncherListenerRefusal({ env, desktop });
  if (listenerRefusal) return deny({ reason: listenerRefusal });
  const originRefusal = localPublicOriginRefusal({ env });
  if (originRefusal) return deny({ reason: originRefusal });
  return localOwnerAcceptedPolicy(desktop, capability, deny);
}

function localOwnerAcceptedPolicy(
  desktop: boolean, capability: string | undefined, deny: (required: { reason: string }) => LocalOwnerSignInPolicy,
): LocalOwnerSignInPolicy {
  if (desktop && capability === undefined) return deny({ reason: "missing desktop capability" });
  return desktop ? { enabled: true, routineDesktopEligible: true, acceptsCapability: ({ capability: presented }) =>
    capability !== undefined && typeof presented === "string" && presented.length === 64 && timingSafeTokenMatch({
      presented, expected: capability, timingSafeEqual: ({ left, right }) => timingSafeEqual(left, right),
    }),
  } : { enabled: true, routineDesktopEligible: false };
}

type LocalLaunchEnv = Readonly<Record<string, string | undefined>>;

function classifyLocalOwnerLaunch({ env }: { env: LocalLaunchEnv }, _options = {}) {
  const capability = env.TOVU_DESKTOP_OWNER_SIGNIN;
  return {
    capability,
    desktopLaunch: capability !== undefined || env.TOVU_DESKTOP_OWNER_PID !== undefined,
    desktop: /^[a-f0-9]{64}$/.test(capability ?? ""),
  };
}

function localLaunchEnvironmentRefusal(
  { env, desktopLaunch, desktop, parentPid }: { env: LocalLaunchEnv; desktopLaunch: boolean; desktop: boolean; parentPid: number },
  _options = {},
): string | undefined {
  if (desktopLaunch && (!desktop || env.TOVU_DESKTOP_OWNER_PID !== String(parentPid))) return "invalid desktop capability or launcher parent";
  if ((!desktop && env.NODE_ENV !== "development") || resolveRuntimeMode({ env }) === "production") return "production or non-development mode";
  return undefined;
}

function localDeploymentRefusal(
  { env, desktop, pathExists }: { env: LocalLaunchEnv; desktop: boolean; pathExists?: (path: string) => boolean },
  _options = {},
): string | undefined {
  try {
    // A packaged local desktop may use NODE_ENV=production. Its private launch capability is
    // the admission signal; actual container/platform deployment signals still refuse it.
    const signals = detectDeploymentSignals({ env }, { pathExists });
    if (signals.some((signal) => !desktop || signal !== "NODE_ENV=production")) return "deployment detected";
  } catch { return "deployment status could not be verified"; }
  return undefined;
}

function localLauncherListenerRefusal(
  { env, desktop }: { env: LocalLaunchEnv; desktop: boolean },
  _options = {},
): string | undefined {
  const launcherPid = Number(desktop ? env.TOVU_DESKTOP_OWNER_PID : env.TOVU_DEV_SUPERVISOR_PID ?? env.TOVU_LOCAL_SITE_OWNER_PID);
  if (!Number.isSafeInteger(launcherPid) || launcherPid < 1) return "no local dev launcher";
  try {
    if (!isLoopbackHost({ host: resolveBindHost({ raw: env.TOVU_HOST, fallback: undefined, source: "--host/TOVU_HOST", invalidHost: ({ message }) => new ValidationError({ message }) }) })) return "listener is not loopback-only";
  } catch { return "listener address is invalid"; }
  return undefined;
}

function localPublicOriginRefusal({ env }: { env: LocalLaunchEnv }, _options = {}): string | undefined {
  if (env.TOVU_PUBLIC_URL) {
    try {
      const url = new URL(env.TOVU_PUBLIC_URL);
      if (!isLocalAdminUrl({ url })) return "public origin is not loopback";
    } catch { return "public origin is invalid"; }
  }
  return undefined;
}

/** Capture the launch policy and immediately erase the private environment keys, even on refusal.
 * Children inherit env; keeping this secret there would arm unrelated servers they launch.
 * @complexity O(n) for n environment keys; policy checks are bounded.
 */
export function consumeLocalOwnerSignIn(
  { env }: { env: Record<string, string | undefined> },
  options: Parameters<typeof resolveLocalOwnerSignIn>[1] = {},
): LocalOwnerSignInPolicy {
  const snapshot = { ...env };
  delete env.TOVU_DESKTOP_OWNER_SIGNIN;
  delete env.TOVU_DESKTOP_OWNER_PID;
  return resolveLocalOwnerSignIn({ env: snapshot }, options);
}

// Process boot state is intentionally captured once, before any server child can inherit env.
// Route/middleware defaults share this policy; re-reading the scrubbed env would disable re-entry.
export const bootLocalOwnerSignIn = consumeLocalOwnerSignIn({ env: process.env });

/** Only the loopback host spellings our browser/desktop launchers use. @complexity O(1). */
export function isLocalAdminUrl({ url }: { url: URL }, _optional = {}): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

/** Reject DNS rebinding, cross-origin forms and forged forwarding headers before minting.
 * Fetch metadata is browser protection, not proof against a client that forges all headers.
 * @complexity O(h), h = request header names (bounded by the HTTP server).
 */
export function allowsLocalOwnerSignInRequest(
  { host, origin, fetchSite, fetchMode, headers }: {
    host: string | undefined; origin: string | undefined; fetchSite: string | undefined;
    fetchMode: string | undefined; headers: Readonly<Record<string, string | string[] | undefined>>;
  },
  _optional = {},
): boolean {
  // This POST is issued by fetch(), so navigation/form and no-cors requests have no valid use.
  if (!host || !origin || fetchSite !== "same-origin" || fetchMode !== "cors") return false;
  if (hasProxyMarkerHeaders({ headers })) return false;
  try {
    const url = new URL(origin);
    return isLocalAdminUrl({ url }) && url.origin === origin && url.host === host;
  } catch { return false; }
}

export function hasProxyMarkerHeaders(
  { headers }: { headers: Readonly<Record<string, string | string[] | undefined>> },
  _options = {},
): boolean {
  // A local tunnel has a loopback socket and may rewrite Host; refuse marker presence, even empty.
  for (const name of Object.keys(headers)) {
    const key = name.toLowerCase();
    if (key.startsWith("x-forwarded-") || key.startsWith("x-envoy-") || key.startsWith("x-ms-") || ["forwarded", "x-real-ip", "via", "cf-connecting-ip", "true-client-ip", "x-original-host", "x-client-ip", "x-cluster-client-ip", "fastly-client-ip", "tailscale-user-login", "x-original-forwarded-for"].includes(key)) return true;
  }
  return false;
}

/** Only the owning Electron partition receives this header on the scoped admin routes. */
export function acceptsDesktopOwnerCapability(
  { req }: { req: Pick<import("node:http").IncomingMessage, "headers"> },
  { localOwnerSignIn = bootLocalOwnerSignIn }: { localOwnerSignIn?: LocalOwnerSignInPolicy } = {},
): boolean {
  const capability = req.headers["x-tovu-desktop-owner-signin"];
  return localOwnerSignIn.enabled && typeof capability === "string" && !hasProxyMarkerHeaders({ headers: req.headers })
    && localOwnerSignIn.acceptsCapability?.({ capability }) === true;
}
