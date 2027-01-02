import { isolatedCatalogHome } from "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { Express } from "express";

import { disableServerForms } from "#src/features/site-export/server-forms";
import { createApp, createRouteDeps } from "../app.js";

/**
 * @file A static copy has no server. Every public route of the real app is either a file the copy
 * holds, disabled in the copy by the export rewrite, or listed below with why it needs neither.
 * A new route fails here until one of those is true.
 */

interface Layer {
  name: string;
  regexp: RegExp & { fast_slash?: boolean };
  route?: { path: unknown; methods: Record<string, boolean>; stack: { name: string }[] };
  handle: { stack?: Layer[] };
}

/** Middleware that only guards, parses or reports; it answers no address of its own. */
const NOT_AN_ENDPOINT = /^(requireAdminSessionMiddleware|requirePublishTrustMiddleware|captureRouteError|parsePublicJsonBody|handleBodyError|rawParser|respondTo\w+|themeAssetSecurityHeaders)$/;
const ADMIN_GUARD = "requireAdminSessionMiddleware";

interface Endpoint { key: string; method: string; path: string }

function layersOf({ stack }: { stack: Layer[] }, _optional = {}): Layer[] {
  return stack.flatMap(layer => [layer, ...(layer.handle.stack && !layer.route ? layersOf({ stack: layer.handle.stack }) : [])]);
}

function routeEndpoints({ route }: { route: NonNullable<Layer["route"]> }, _optional = {}): Endpoint[] {
  if (route.stack.some(entry => entry.name === ADMIN_GUARD)) return [];
  const paths = Array.isArray(route.path) ? route.path : [route.path];
  // `app.all` lists every verb; one row says the same.
  const verbs = Object.keys(route.methods);
  const methods = verbs.length > 4 ? ["all"] : verbs;
  return paths.flatMap(entry => methods.map(method => ({ key: `${method} ${String(entry)}`, method, path: String(entry) })));
}

function publicEndpoints({ app }: { app: Express }, _optional = {}): Endpoint[] {
  const layers = layersOf({ stack: (app as unknown as { _router: { stack: Layer[] } })._router.stack });
  const guards = layers.filter(layer => !layer.route && layer.name === ADMIN_GUARD && !layer.regexp.fast_slash);
  const isAdmin = (address: string) => guards.some(guard => guard.regexp.test(address));
  const routes = layers.flatMap(layer => layer.route ? routeEndpoints({ route: layer.route }) : [])
    .filter(entry => !isAdmin(sample({ path: entry.path })));
  const mounts = layers.filter(layer => !layer.route && !layer.handle.stack && !layer.regexp.fast_slash && !NOT_AN_ENDPOINT.test(layer.name))
    .map(layer => ({ key: `use ${layer.regexp.source}`, method: "use", path: layer.regexp.source }))
    .filter(entry => !/^\^\\\/(api\\\/admin|__compare|admin)/.test(entry.path));
  return [...routes, ...mounts];
}

/** A concrete address for a route pattern. */
function sample({ path: pattern }: { path: string }, _optional = {}): string {
  return pattern.replace(/:\w+(\.:\w+)?\??/g, "x").replace(/\*/g, "x");
}

const FILE_IN_COPY = "the export writes it as a file";
const COPIED_ASSET = "the export copies the files pages reference";
const SCRIPT_LEFT_OUT = "only called by a script the export leaves out of pages";
const NOT_LINKED = "reached from the running server's own flows, never from a public page";
const OPERATIONS = "health checks for whoever runs the server";
const FORM_DISABLED = "posted to by a form, which the export disables";
const ARCHIVE_LINKS_DISABLED = "the export disables links to category and tag archives";
const MEMBER_PAGES_ONLY = "only used from the member pages, which a static copy does not hold";

/** Why each route that is not a disabled link needs nothing more in a static copy. */
const HANDLED: Readonly<Record<string, string>> = {
  "get /": FILE_IN_COPY,
  "get /:slug": FILE_IN_COPY,
  "get /:typeKey/:slug": FILE_IN_COPY,
  "get /archive/:kind/:id": ARCHIVE_LINKS_DISABLED,
  "get /\\/page\\/[^/]+\\/?$/": FILE_IN_COPY,
  "get /\\/_more\\/[^/]+\\/[^/]+\\/?$/": FILE_IN_COPY,
  "get /^\\/[^/]+\\/.+/": FILE_IN_COPY,
  "get /robots.txt": FILE_IN_COPY,
  "get /sitemap.xml": FILE_IN_COPY,
  "get /feed.xml": FILE_IN_COPY,
  "get /llms.txt": FILE_IN_COPY,
  "get /m/:assetId/:transformSpec/:filename": COPIED_ASSET,
  "get /m/:assetId/original": COPIED_ASSET,
  "get /m/:assetId/original.:ext": COPIED_ASSET,
  "get /api/agent-plugin-exports/v1/:pluginId/:component/*": COPIED_ASSET,
  "get /_consent/client.min.js": COPIED_ASSET,
  "get /_consent/extensions.min.js": COPIED_ASSET,
  "get /_consent/load.js": COPIED_ASSET,
  "get /_analytics/pageview.js": "the export writes an empty script",
  "get /_consent/context": SCRIPT_LEFT_OUT,
  "post /_consent": "consent is kept in the browser; the export warns when a record cannot be saved",
  "post /_analytics/e": SCRIPT_LEFT_OUT,
  "get /_jini/browser-analytics": SCRIPT_LEFT_OUT,
  "get /_jini/browser-analytics/site/diagnostics.js": SCRIPT_LEFT_OUT,
  "post /api/site-assistant/chat": SCRIPT_LEFT_OUT,
  "post /api/site-assistant/confirm": SCRIPT_LEFT_OUT,
  "post /api/site-assistant/frontend-sessions/credentials": SCRIPT_LEFT_OUT,
  "post /api/site/comments": FORM_DISABLED,
  "post /forms/:slug/submit": FORM_DISABLED,
  "post /newsletter/unsubscribe": FORM_DISABLED,
  "post /api/members/v1/workspaces/:workspaceId/sign-in": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/sign-in/complete": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/sign-out": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/password/sign-in": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/password/set": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/forgot-password": SCRIPT_LEFT_OUT,
  "post /api/members/v1/workspaces/:workspaceId/reset-password": SCRIPT_LEFT_OUT,
  "get /api/members/v1/workspaces/:workspaceId/login-providers": SCRIPT_LEFT_OUT,
  "get /api/members/v1/workspaces/:workspaceId/me": SCRIPT_LEFT_OUT,
  "all /api/members/v1/workspaces/:workspaceId/identities/:providerId/unlink": MEMBER_PAGES_ONLY,
  "all /api/members/v1/workspaces/:workspaceId/oidc/:providerId/start": MEMBER_PAGES_ONLY,
  "all /api/members/v1/workspaces/:workspaceId/oidc/:providerId/callback": MEMBER_PAGES_ONLY,
  "all /api/members/v1/workspaces/:workspaceId/oidc/:providerId/verify-email": MEMBER_PAGES_ONLY,
  "get /api/search": "the export takes the search button's hook out of pages",
  "use ^\\/theme-assets(?:\\/([^/]+?))\\/?(?=\\/|$)|^\\/theme-preview-assets(?:\\/([^/]+?))(?:\\/([^/]+?))\\/?(?=\\/|$)": COPIED_ASSET,
  "use ^\\/agent-icons\\/?(?=\\/|$)": COPIED_ASSET,
  "use ^\\/_consent\\/p\\/?(?=\\/|$)": "consent is kept in the browser; the export warns when a record cannot be saved",
  "use ^\\/_jini\\/browser-analytics\\/?(?=\\/|$)": SCRIPT_LEFT_OUT,
  "use ^\\/api\\/site-assistant\\/frontend-sessions\\/credentials\\/?(?=\\/|$)": SCRIPT_LEFT_OUT,
  "use ^\\/api\\/site-assistant\\/frontend-sessions\\/stream\\/?(?=\\/|$)": SCRIPT_LEFT_OUT,
  "use ^\\/api\\/p\\/?(?=\\/|$)": "plugin endpoints: forms posting to them are disabled like any other",
};

/** Addresses only the running server's own flows, scripts or API clients use. */
const SERVER_ONLY: Readonly<Record<string, string>> = {
  "get /health": OPERATIONS,
  "get /healthz": OPERATIONS,
  "get /readyz": OPERATIONS,
  "get /^\\/[a-f0-9]{64}\\.txt$/": "read from the running site by the search service it notifies",
  "get /_share/:token/:file": "private links the owner hands out, served by the running site",
  "use ^\\/_share\\/?(?=\\/|$)": "private links the owner hands out, served by the running site",
  "use ^\\/api\\/assistant\\/chats\\/?(?=\\/|$)": NOT_LINKED,
  "get /api/agent-plugin-surfaces/v1/:pluginId/:surfaceId/*": NOT_LINKED,
  "get /api/agent-plugins/connections/oauth/callback": NOT_LINKED,
  "get /api/mcp-servers/oauth/callback/:serverId": NOT_LINKED,
  "get /api/content/v1/workspaces/:workspaceId/posts/:slug": "a JSON API for other programs",
  "get /api/publish-trust/v1/identity": NOT_LINKED,
  "post /api/publish-trust/v1/challenge": NOT_LINKED,
  "post /api/publish-trust/v1/session": NOT_LINKED,
  "get /api/sign-in-handoff/:token": NOT_LINKED,
  "get /mcp-ui/sandbox-proxy.html": NOT_LINKED,
  "get /theme-explore/:themeId/:pageId": NOT_LINKED,
  "get /theme-explore/:themeId/partial/:partialId": NOT_LINKED,
  "post /api/workspaces/:workspaceId/storage/screenshots/preview": NOT_LINKED,
  "post /api/workspaces/:workspaceId/storage/screenshots/apply": NOT_LINKED,
  "get /internal/component-catalog": NOT_LINKED,
  "post /internal/agent-daemon-core": NOT_LINKED,
  "post /internal/agent-plugin-preflight": NOT_LINKED,
  "post /internal/desktop-mcp-capability": NOT_LINKED,
};

/** Which of these addresses the folder export's own rewrite leaves clickable. */
async function survivingLinks({ addresses }: { addresses: string[] }, _optional = {}): Promise<Set<string>> {
  const outputDir = await mkdtemp(path.join(tmpdir(), "tovu-static-routes-"));
  try {
    const data = addresses.map(address => `<a href="${address}">link</a>`).join("\n");
    const page = { path: "/", kind: "home", outputFile: "index.html", data };
    const report = await disableServerForms({ report: {
      outputDir, routes: { succeeded: [page], failed: [] }, assets: { succeeded: [], failed: [] },
      skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
    } as never });
    return new Set(addresses.filter(address => report.routes.succeeded[0]!.data.includes(`href="${address}"`)));
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

/** The consent routes are mounted only when a site has a cookie consent publication. */
function withCookieConsent(deps: ReturnType<typeof createRouteDeps>): ReturnType<typeof createRouteDeps> {
  deps.cookieConsent = { regionResolvers: async () => [] } as unknown as typeof deps.cookieConsent;
  return deps;
}

process.env.TOVU_ADMIN_DIST = path.join(isolatedCatalogHome, "static-routes-admin-dist");
process.env.TOVU_SITE_CHAT_DIST = path.join(isolatedCatalogHome, "static-routes-site-chat-dist");

const endpoints = [
  createApp(createRouteDeps()),
  createApp(createRouteDeps(), { activateAssistantFederation: true }),
  createApp(createRouteDeps(), { stopForIdle: () => undefined }),
  createApp(withCookieConsent(createRouteDeps())),
].flatMap(app => publicEndpoints({ app }))
  // The consent client's address carries its content hash.
  .map(entry => ({ ...entry, key: entry.key.replace(/client-[0-9a-f]+\.min\.js/, "client.min.js") }));

test("every public route that needs a server is disabled in a static copy or listed as handled", async () => {
  const unlisted = [...new Map(endpoints.filter(entry => !HANDLED[entry.key] && !SERVER_ONLY[entry.key]).map(entry => [entry.key, entry])).values()];
  const links = unlisted.filter(entry => entry.method === "get" && !entry.path.startsWith("/\\"));
  const surviving = await survivingLinks({ addresses: links.map(entry => sample({ path: entry.path })) });
  const unhandled = unlisted.filter(entry => !links.includes(entry) || surviving.has(sample({ path: entry.path }))).map(entry => entry.key).sort();
  assert.deepEqual(unhandled, []);
});

test("links to category and tag archives are disabled in a static copy, other archive pages stay", async () => {
  const addresses = ["/archive/category/news", "/archive/tag/launch", "/archive/2026"];
  assert.deepEqual([...await survivingLinks({ addresses })], ["/archive/2026"]);
});

test("the site search button is taken out of a static copy", async () => {
  const data = '<button type="button" data-site-search-open hidden>Search</button>';
  const outputDir = await mkdtemp(path.join(tmpdir(), "tovu-static-search-"));
  try {
    const page = { path: "/", kind: "home", outputFile: "index.html", data };
    const report = await disableServerForms({ report: {
      outputDir, routes: { succeeded: [page], failed: [] }, assets: { succeeded: [], failed: [] },
      skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
    } as never });
    assert.doesNotMatch(report.routes.succeeded[0]!.data, /data-site-search-open/);
    assert.match(report.routes.succeeded[0]!.data, /<button type="button"\s+hidden\s+disabled>Search<\/button>/);
    assert.deepEqual(report.droppedReferences.map(({ url }) => url), ["/api/search"]);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});

test("the handled lists name only routes the app still has", () => {
  const present = new Set(endpoints.map(entry => entry.key));
  assert.deepEqual([...Object.keys(HANDLED), ...Object.keys(SERVER_ONLY)].filter(key => !present.has(key)), []);
});
