import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { registerAdminThemePreviewRoute } from "../preview.js";
import { extractRouteHandler as extractMounted } from "#src/server/__tests__/helpers/http-test-server";
import type { SitePreviewService, SitePreviewTarget } from "#src/features/sites/index";

/** The mounted raw route reads a request's headers, method and query (the old handler read none): give the fake request those. */
function extractRouteHandler(...args: Parameters<typeof extractMounted>) {
  const handler = extractMounted(...args);
  return (req: object, res: unknown) => handler({ headers: {}, method: "GET", query: {}, get: () => undefined, ...req }, res);
}

const ROUTE = "/api/admin/v1/workspaces/:workspaceId/themes/:themeId/preview";

function theme(id: string, { tier = "static", pages = { index: "<main></main>" }, dir = `/themes/${id}` }: { tier?: string; pages?: Record<string, string>; dir?: string } = {}) {
  return { status: "valid", manifest: { id, tier }, dir, pages };
}

/** A capture queue whose stored versions live in a map; `capture` decides what a drain writes. */
function fakeService({ stored = {}, capture = () => 5_000 }: { stored?: Record<string, number>; capture?: (target: SitePreviewTarget) => number | null } = {}) {
  const versions = new Map(Object.entries(stored));
  const enqueued: SitePreviewTarget[] = [];
  const pending: SitePreviewTarget[] = [];
  const service: SitePreviewService = {
    versions({ sites, targets }) {
      const result: Record<string, number> = {};
      for (const site of sites) {
        const version = versions.get(site.name);
        if (version !== undefined && !(Date.parse(site.createdAt) > version)) result[site.name] = version;
      }
      for (const target of targets) {
        if (result[target.name] === undefined) { enqueued.push(target); pending.push(target); }
      }
      return result;
    },
    read: ({ name }) => (versions.has(name) ? Buffer.from(`jpeg:${name}:${versions.get(name)}`) : null),
    async idle() {
      for (let target = pending.shift(); target; target = pending.shift()) {
        const written = capture(target);
        if (written !== null) versions.set(target.name, written);
      }
    },
  };
  return { service, enqueued };
}

function response() {
  const capture: { status?: number; headers?: Record<string, string>; body?: unknown; json?: unknown; redirect?: [number, string] } = {};
  const res = {
    locals: { principal: { id: "operator" } } as Record<string, unknown>,
    status(code: number) { capture.status = code; return res; },
    set(headers: Record<string, string>) { capture.headers = { ...capture.headers, ...headers }; return res; },
    // The raw writer sets `statusCode` and header names one by one (lower-case from a web `Response`).
    on() { return res; },
    off() { return res; },
    set statusCode(code: number) { capture.status = code; },
    setHeader(name: string, value: string) {
      const canonical = name.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("-");
      capture.headers = { ...capture.headers, [canonical]: value };
      return res;
    },
    append() { return res; },
    send(body: unknown) {
      capture.body = body;
      if (capture.headers?.["Content-Type"]?.startsWith("application/json")) capture.json = JSON.parse(String(body));
      return res;
    },
    json(body: unknown) { capture.json = body; return res; },
    redirect(status: number, url: string) { capture.redirect = [status, url]; return res; },
  };
  return { res, capture };
}

function route({ themes = [theme("editorial-rose")], service, allowed = true, contentVersion = 1_000, shipped = null as string | null, routeErrors = createRouteIncidentReporter().errors }: {
  themes?: ReturnType<typeof theme>[]; service?: SitePreviewService; allowed?: boolean; contentVersion?: number; shipped?: string | null;
  routeErrors?: ReturnType<typeof createRouteIncidentReporter>["errors"];
} = {}) {
  const app = express();
  registerAdminThemePreviewRoute(
    { errors: routeErrors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed, reason: "test" }), themes: themes as never, themePreviews: service ?? null } },
    { contentVersion: () => contentVersion, shippedImage: () => shipped, waitMs: 50 },
  );
  const handler = extractRouteHandler(app, "get", ROUTE);
  return async (themeId: string, workspaceId = "ws") => {
    const { res, capture } = response();
    await handler({ params: { workspaceId, themeId }, socket: { localPort: 3000, encrypted: true } }, res as never);
    return capture;
  };
}

test("a capture taken after the theme's last edit is served as-is, with no new capture queued", async () => {
  const { service, enqueued } = fakeService({ stored: { "editorial-rose": 2_000 } });
  const got = await route({ service, contentVersion: 1_000 })("editorial-rose");
  assert.equal(got.status, 200);
  assert.equal(String(got.body), "jpeg:editorial-rose:2000");
  assert.equal(got.headers?.["Content-Type"], "image/jpeg");
  assert.equal(got.headers?.["Cache-Control"], "private, max-age=31536000, immutable");
  assert.deepEqual(enqueued, []);
});

test("a theme edited (or copied, created, imported) after its capture is re-captured from its OWN render first", async () => {
  // Root cause: a copied theme's only picture was its source's `screenshots/`, never its own look.
  const { service, enqueued } = fakeService({ stored: { "editorial-rose": 500 }, capture: () => 9_000 });
  const got = await route({ service, contentVersion: 1_000 })("editorial-rose");
  assert.deepEqual(enqueued, [{ name: "editorial-rose", url: "https://localhost:3000/theme-explore/editorial-rose/index", lifecycle: "1000" }]);
  assert.equal(got.status, 200);
  assert.equal(String(got.body), "jpeg:editorial-rose:9000");
});

test("a theme without an index page is captured at its first page", async () => {
  const { service, enqueued } = fakeService();
  await route({ service, themes: [theme("one-pager", { pages: { home: "<main></main>" } })] })("one-pager");
  assert.equal(enqueued[0]?.url, "https://localhost:3000/theme-explore/one-pager/home");
});

test("when no capture can be made the card falls back to the shipped screenshot, uncached, else 404", async () => {
  const failing = fakeService({ capture: () => null });
  const fallback = await route({ service: failing.service, shipped: "/theme-assets/editorial-rose/screenshots/index.png" })("editorial-rose");
  assert.deepEqual(fallback.redirect, [302, "/theme-assets/editorial-rose/screenshots/index.png"]);
  assert.equal(fallback.headers?.["Cache-Control"], "no-store");
  const none = await route({ service: failing.service })("editorial-rose");
  assert.equal(none.status, 404);
  assert.equal(none.headers?.["Cache-Control"], "no-store");
  // Captures off (production, install-dir boot): the shipped screenshot, without touching a queue.
  assert.deepEqual((await route({ shipped: "/theme-assets/editorial-rose/screenshots/index.png" })("editorial-rose")).redirect,
    [302, "/theme-assets/editorial-rose/screenshots/index.png"]);
});

test("a capture that outlasts the wait is not awaited: the fallback answers and the capture lands for next time", async () => {
  const slow: SitePreviewService = { versions: () => ({}), read: () => null, idle: () => new Promise(() => {}) };
  const got = await route({ service: slow })("editorial-rose");
  assert.equal(got.status, 404);
});

test("unknown, invalid and non-static themes, another workspace, and a denied caller never reach the queue", async () => {
  const { service, enqueued } = fakeService();
  const get = route({ service, themes: [theme("editorial-rose"), theme("shop", { tier: "templated" }), { ...theme("broken"), status: "invalid" }] });
  assert.equal((await get("missing")).status, 404);
  assert.equal((await get("shop")).status, 404);
  assert.equal((await get("broken")).status, 404);
  assert.equal((await get("editorial-rose", "other")).status, 404);
  assert.equal((await route({ service, allowed: false })("editorial-rose")).status, 403);
  assert.deepEqual(enqueued, []);
});

test("empty pages skip the capture queue and use the uncached fallback", async () => {
  const service: SitePreviewService = {
    versions: () => { throw new Error("queue must not be queried"); },
    read: () => { throw new Error("capture must not be read"); },
    idle: async () => { throw new Error("queue must not be drained"); },
  };
  const got = await route({ service, themes: [theme("empty", { pages: {} })], shipped: "/fallback.png" })("empty");
  assert.deepEqual(got.redirect, [302, "/fallback.png"]);
  assert.equal(got.headers?.["Cache-Control"], "no-store");
});

test("a recorded capture with missing bytes uses the shipped image", async () => {
  const { service } = fakeService({ stored: { "editorial-rose": 2_000 } });
  service.read = () => null;
  const got = await route({ service, shipped: "/fallback.png" })("editorial-rose");
  assert.deepEqual(got.redirect, [302, "/fallback.png"]);
});

test("a rejected queue drain still rechecks and serves a completed capture", async () => {
  let calls = 0;
  const service: SitePreviewService = {
    versions: (): Record<string, number> => (++calls < 3 ? {} : { "editorial-rose": 2_000 }),
    read: () => Buffer.from("completed"),
    idle: async () => { throw new Error("drain failed after capture"); },
  };
  const got = await route({ service })("editorial-rose");
  assert.equal(got.status, 200);
  assert.equal(String(got.body), "completed");
  assert.equal(calls, 3);
});

test("without a serving socket address, no capture is enqueued or read", async () => {
  const { service, enqueued } = fakeService();
  const app = express();
  registerAdminThemePreviewRoute({ errors: createRouteIncidentReporter().errors, app, deps: {
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    themes: [theme("editorial-rose")] as never, themePreviews: service,
  } }, { contentVersion: () => 1_000, shippedImage: () => "/fallback.png" });
  service.read = () => { throw new Error("unrecorded capture must not be read"); };
  const { res, capture } = response();
  await extractRouteHandler(app, "get", ROUTE)({ params: { workspaceId: "ws", themeId: "editorial-rose" }, socket: {} }, res as never);
  assert.deepEqual(capture.redirect, [302, "/fallback.png"]);
  assert.deepEqual(enqueued, []);
});

test("capture lookup errors retain the internal-error response", async (t) => {
  t.mock.method(console, "error", () => {});
  const service: SitePreviewService = {
    versions: () => { throw new Error("store offline"); }, read: () => null, idle: async () => {},
  };
  const got = await route({ service })("editorial-rose");
  assert.equal(got.status, 500);
  assertAdminResponse({ actual: got.json, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: {"message": "The theme operation could not be completed.", "action": "Check the result before repeating this operation. Copy details and report this problem.", "step": "theme operation"} });
});

test("a host that wires neither a preview service nor a site binding serves the shipped screenshot", async () => {
  const app = express();
  registerAdminThemePreviewRoute(
    { errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), themes: [theme("editorial-rose")] as never } },
    { contentVersion: () => 1_000, shippedImage: ({ id }) => `/theme-assets/${id}/screenshots/index.png`, waitMs: 50 },
  );
  const { res, capture } = response();
  await extractRouteHandler(app, "get", ROUTE)({ params: { workspaceId: "ws", themeId: "editorial-rose" }, socket: { localPort: 3000 } }, res as never);
  assert.deepEqual(capture.redirect, [302, "/theme-assets/editorial-rose/screenshots/index.png"]);
});

test("a theme with no pages map skips the capture queue and uses the fallback", async () => {
  const service: SitePreviewService = {
    versions: () => { throw new Error("queue must not be queried"); },
    read: () => { throw new Error("capture must not be read"); },
    idle: async () => { throw new Error("queue must not be drained"); },
  };
  const got = await route({ service, themes: [{ ...theme("bare"), pages: undefined } as never], shipped: "/fallback.png" })("bare");
  assert.deepEqual(got.redirect, [302, "/fallback.png"]);
});

// Route-param guards (`String(req.params.X ?? "")`): absent params read as "" and 404 cleanly.
test("absent workspaceId or themeId params fall back to the empty string and 404", async () => {
  const { service, enqueued } = fakeService();
  const app = express();
  registerAdminThemePreviewRoute(
    { errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), themes: [theme("editorial-rose")] as never, themePreviews: service } },
    { contentVersion: () => 1_000, shippedImage: () => null, waitMs: 50 },
  );
  const handler = extractRouteHandler(app, "get", ROUTE);
  const noWorkspace = response();
  await handler({ params: {}, socket: {} }, noWorkspace.res as never);
  assert.deepEqual([noWorkspace.capture.status, noWorkspace.capture.json], [404, { error: "workspace was not found" }]);
  const noTheme = response();
  await handler({ params: { workspaceId: "ws" }, socket: {} }, noTheme.res as never);
  assert.deepEqual([noTheme.capture.status, noTheme.capture.json], [404, { code: "THEME_NOT_FOUND", error: "no such static theme" }]);
  assert.deepEqual(enqueued, []);
});

test("with no explicit preview service, the queue is resolved from the host's site binding", async () => {
  const { service, enqueued } = fakeService({ stored: { "editorial-rose": 2_000 } });
  const binding = { name: "site-a", dir: "/sites/site-a" } as never;
  const resolvedFor: unknown[] = [];
  const app = express();
  registerAdminThemePreviewRoute(
    { errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), themes: [theme("editorial-rose")] as never, siteBinding: binding } },
    { contentVersion: () => 1_000, shippedImage: () => null, waitMs: 50, previewServiceForHost: ({ binding: b }) => { resolvedFor.push(b); return service; } },
  );
  const { res, capture } = response();
  await extractRouteHandler(app, "get", ROUTE)({ params: { workspaceId: "ws", themeId: "editorial-rose" }, socket: { localPort: 3000 } }, res as never);
  assert.deepEqual(resolvedFor, [binding]);
  assert.equal(String(capture.body), "jpeg:editorial-rose:2000");
  assert.deepEqual(enqueued, []);
});

test("a failed wait for the capture queue is recorded as an incident", async (t) => {
  t.mock.method(console, "warn", () => {});
  const incidents = createRouteIncidentReporter();
  const { service } = fakeService();
  service.idle = async () => { throw new Error("capture queue broke"); };

  await route({ service, routeErrors: incidents.errors })("editorial-rose");

  assert.equal(incidents.entries.length, 1);
  assert.match((incidents.entries[0]!.meta as { diagnostic: string }).diagnostic, /capture queue broke/);
});
