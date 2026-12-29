import { isLoopbackPeerAddress } from "@jini-ai/core/net";
/** Tovu's private route classification. Never derive a listener from Host or forwarding headers. */
import type { IncomingMessage } from "node:http";
import type { Express, Request, RequestHandler, Response } from "express";
import { localAccess as policy } from "@tovu/contracts/local-access";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { siteLocalAccess } from "../../runtime/boot/local-access.js";
import type { SiteListener } from "../../runtime/boot/site-listener-origin.js";
import { isAuthenticatedBodyPath } from "./json-body-parsers.js";
import { listenerAddressFor, sendLocalRefusalPage, wantsRefusalPage } from "./local-admission-page.js";

type Access = Pick<typeof siteLocalAccess, "owned" | "mode" | "hasCookie">;
type Options = { listener?: () => SiteListener; localAccess?: Access };
const admitted = new WeakSet<IncomingMessage>();
const BOOT = /^\/api\/admin\/v1\/auth\/(local-)?boot-session\/?$/i;
const SHELL = /^\/admin(?:\/|$)/i;
const HANDOFF = /^\/internal\/desktop-mcp-capability\/?$/i;
const CALLBACK = /^\/internal\/(?:agent-daemon-core|tool-catalog|tool-executions|component-catalog|agent-plugin-preflight)\/?$/i;

/** Dedicated callbacks re-enter the same Express app on a different port. Admission travels with
 * this exact request, bypassing both a second authority comparison and development CORS. */
export function isLocallyAdmitted({ req }: { req: IncomingMessage }, _options = {}): boolean {
  return admitted.has(req);
}

export function isDaemonCallback({ path }: { path: string }, _options = {}): boolean {
  return CALLBACK.test(path);
}

/** Fallback for independently mounted Express routes. Serving entrypoints supply the actual bind
 * and configured spelling, including localhost when it differs from the socket's numeric IP. */
function socketListener(req: IncomingMessage): SiteListener {
  const address = (req.socket.localAddress ?? "").replace(/^::ffff:/, "");
  const host = address.includes(":") ? `[${address}]` : address;
  return { origin: `${"encrypted" in req.socket ? "https" : "http"}://${host}:${req.socket.localPort}`, address };
}

// Routes that read their own non-JSON body; each enforces its content type itself. One table, so a
// new upload route has one place to be declared. `:x` is one path segment.
const WORKSPACE = "/api/admin/v1/workspaces/:workspaceId";
const OWN_BODY_ROUTES = [
  "POST /api/attachments",
  `POST ${WORKSPACE}/posts/:postId/template-preview`,
  `POST ${WORKSPACE}/site-imports/uploads`,
  `POST ${WORKSPACE}/site-imports/:importId/owner`,
  `POST ${WORKSPACE}/plugins/install/zip`,
  `POST ${WORKSPACE}/plugins/install/zip/preview`,
  `POST ${WORKSPACE}/agent-plugins/install/zip`,
  `POST ${WORKSPACE}/agent-plugins/:pluginId/update/zip`,
  `PUT ${WORKSPACE}/site-shares/artifacts/:token/:file`,
].map(route => {
  const [method, path = ""] = route.split(" ");
  return { method, path: new RegExp(`^${path.replace(/:\w+/g, "[^/]+")}/?$`, "i") };
});

function expectsJson(req: IncomingMessage, path: string): boolean {
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(req.method ?? "")) return false;
  if (CALLBACK.test(path) || HANDOFF.test(path) || /^\/api\/admin\/v1\/auth\/boot-session\/?$/i.test(path)) return true;
  if (!req.headers["transfer-encoding"] && !Number(req.headers["content-length"])) return false;
  // Vite streams and plugin-defined formats own their whole prefix. Base64 media and publish
  // bundles are ordinary JSON.
  if (SHELL.test(path) || /^\/api\/p(?:\/|$)/i.test(path)) return false;
  return !OWN_BODY_ROUTES.some(route => route.method === req.method && route.path.test(path));
}

type Refusal = { status: number; code: string };

/** The desktop owner's Local access lock, for a non-internal request on a listener this app owns. */
function lockRefusal(req: IncomingMessage, path: string, access: Access, { boot, upgrade }: { boot: boolean; upgrade: boolean }): Refusal | undefined {
  const mode = access.mode();
  if (!mode) return { status: 503, code: "LOCAL_ACCESS_UNAVAILABLE" };
  const exempt = !upgrade && ((boot && req.method === "POST") ||
    (SHELL.test(path) && (req.method === "GET" || req.method === "HEAD")));
  if (mode === "locked" && !exempt && !access.hasCookie({ req })) return { status: 403, code: "LOCAL_ACCESS_LOCKED" };
  return undefined;
}

/** Internal callbacks never accept a same-origin browser; only the local boot-session route does among boots. */
function allowsSameOrigin({ internal, boot }: { internal: boolean; boot: RegExpExecArray | null }): boolean {
  return !internal && (!boot || Boolean(boot[1]));
}

function check(req: IncomingMessage, path: string, bound: SiteListener, access: Access, upgrade = false): Refusal | undefined {
  if (!isLoopbackPeerAddress({ address: bound.address })) return { status: 403, code: "LOCAL_ACCESS_REFUSED" };
  const internal = CALLBACK.test(path) || HANDOFF.test(path);
  const boot = BOOT.exec(path);
  const verdict = policy.check({
    boundOrigin: bound.origin, rawHeaders: req.rawHeaders, remoteAddress: req.socket.remoteAddress,
    allowSameOrigin: allowsSameOrigin({ internal, boot }), expectsJson: !upgrade && expectsJson(req, path),
  });
  if (!verdict.ok) return verdict;
  const refusal = !internal && access.owned() ? lockRefusal(req, path, access, { boot: Boolean(boot), upgrade }) : undefined;
  if (refusal) return refusal;
  admitted.add(req);
}

/** Check a private socket or WebSocket before it reaches Express or the HMR delegate. */
export function checkLocalSocket(
  { req, path, listener, localAccess = siteLocalAccess, upgrade }: Options & { req: IncomingMessage; path: string; upgrade?: boolean },
  _options = {},
): Refusal | undefined {
  return check(req, path, listener?.() ?? socketListener(req), localAccess, upgrade);
}

/** Protect direct route mounts too. A composed app has already admitted these requests. */
export const requireLocalAdmission: RequestHandler = (req, res, next) => {
  const refusal = !admitted.has(req) && checkLocalSocket({ req, path: req.path });
  if (refusal) { res.status(refusal.status).json({ code: refusal.code }); return; }
  next();
};

function usesDirectAdmission({ supervisedDev, owned, local, bound }: {
  supervisedDev: boolean; owned: boolean; local: boolean; bound: SiteListener;
}): boolean {
  return supervisedDev || owned || (local && isLoopbackPeerAddress({ address: bound.address }));
}

/** Admin routes on a direct listener, the proxied admin shell, and the boot and callback routes on any listener. */
function refuseVisitor({ req, res, status, bound }: { req: Request; res: Response; status: number; bound: SiteListener }): void {
  const address = status === 403 ? listenerAddressFor({ req, bound }) : undefined;
  if (address) return void res.set("Cache-Control", "no-store").redirect(302, address);
  sendLocalRefusalPage({ res, status, bound });
}

function routeNeedsAdmission({ path, direct, proxied }: { path: string; direct: boolean; proxied: boolean }): boolean {
  const admin = SHELL.test(path) || /^\/api\/admin(?:\/|$)/i.test(path) || isAuthenticatedBodyPath({ path });
  return (direct && admin) || (proxied && SHELL.test(path)) ||
    BOOT.test(path) || CALLBACK.test(path) || HANDOFF.test(path);
}

/** Mount before CORS, public parsers and the private router. Public and member routes fall through. */
export function applyLocalAdmission(
  { app, listener, localAccess = siteLocalAccess }: Options & { app: Express },
  _options = {},
): void {
  const proxied = Boolean(process.env.TOVU_ADMIN_DEV_PROXY_URL);
  const supervisedDev = Boolean(process.env.TOVU_DEV_SUPERVISOR_PID);
  const local = resolveRuntimeMode() === "local";
  app.use(function admitLocalRequest(req, res, next) {
    if (admitted.has(req)) return next();
    const path = req.path;
    const bound = listener?.() ?? socketListener(req);
    const direct = usesDirectAdmission({ supervisedDev, owned: localAccess.owned(), local, bound });
    if (!routeNeedsAdmission({ path, direct, proxied })) return next();
    const refusal = check(req, path, bound, localAccess);
    if (!refusal) return next();
    if (SHELL.test(path) && wantsRefusalPage({ req })) return refuseVisitor({ req, res, status: refusal.status, bound });
    res.status(refusal.status).json({ code: refusal.code });
  });
}
