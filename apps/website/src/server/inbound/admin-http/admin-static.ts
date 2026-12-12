import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import type { Express, Response } from "express";

import { failureReporterOf, reportServerFailure } from "../shared/failure-recording.js";
import { markTerminalResponse } from "../shared/request-admissions.js";
import { requireLocalAdmission } from "../shared/local-admission.js";
import { forwardWithoutCookie } from "./admin-dev-proxy.js";
import { createDevProxyRequestHandler } from "@jini-ai/http-kit/dev-proxy";
import { seaApi } from "@jini-ai/cms/admin-http/sea-runtime";
import type { SeaApi } from "@jini-ai/cms/admin-http/sea-runtime";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** The dev proxy's reply when the Vite origin is unreachable: the 502 text the proxy always answered.
 * @complexity O(1). */
function writeDevProxyFailure({ res, error }: { res: Response; error: Error }, _optional = {}): void {
  const { errorId } = reportServerFailure({ error, operation: "admin.dev-proxy" }, { reporter: failureReporterOf({ res }), res });
  markTerminalResponse({ res }, { errorId });
  res
    .status(502)
    .type("text/plain")
    .send(`Start the admin development server and reload this page. Report this error ID if it still fails: ${errorId}`);
}

function sendSeaAsset({ sea, key, res }: { sea: SeaApi; key: string; res: Response }, _optional = {}): boolean {
  return orFallbackSync({ work: () => {
    const asset = sea.getAsset(key);
    res.setHeader("Content-Type", MIME[path.extname(key)] ?? "application/octet-stream");
    res.end(Buffer.from(asset));
    return true;
  }, fallback: false, step: "Serve bundled admin asset" });
}

/**
 * @file Serves the built admin SPA at /admin.
 *
 * Purpose:
 * In a packaged deployment (single binary or plain `node dist`), the admin
 * shell is static files built by Vite (`apps/admin/dist`). During SPA
 * navigation any /admin/* path must fall back to index.html.
 *
 * Behavior when no build exists (pure dev — Vite serves the shell itself):
 * /admin responds with a pointer to the Vite dev URL instead of 404ing.
 *
 * Dev-proxy mode (`TOVU_ADMIN_DEV_PROXY_URL`, e.g. `https://localhost:5173`):
 * proxies /admin/* to Vite's dev server instead of serving `distDir`, so a
 * stale build is never shown while iterating and the browser never leaves
 * this server's own origin (`https://localhost:3000/admin/`, not Vite's
 * `:5173`). Vite's HMR WebSocket is the one thing an ordinary request proxy
 * cannot carry — `admin-dev-proxy.ts`'s `registerAdminDevProxyUpgrade` (wired
 * from `index.ts` against the raw server, not this Express app) forwards the
 * `upgrade` event that carries it; see that module's doc for how a same-origin
 * proxy still gets a working HMR socket. Opt-in only — unset in
 * production/packaged builds, where this env var must never be set.
 *
 * Before this proxy, dev-proxy mode redirected the browser to Vite's own
 * origin instead — simpler (Vite's own WS client needs no help when the
 * browser is already on its origin), but it meant `:3000/admin/` never
 * actually worked, only redirected away from itself.
 */
export function registerAdminStatic({ app, distDir }: { app: Express; distDir: string }, _optional: Record<string, never> = {}): void {
  const indexHtml = path.join(distDir, "index.html");

  // Single-binary mode: the admin build is embedded as SEA assets. Always
  // wins over dev-proxy mode — a packaged binary has no "dev" concept.
  const sea = seaApi({ orFallbackSync });
  if (sea) {
    app.get(["/admin", "/admin/"], (_req, res) => {
      sendSeaAsset({ sea, key: "admin/index.html", res });
    });
    app.get("/admin/*", (req, res) => {
      const rel = req.path.replace(/^\/admin\//, "");
      if (sendSeaAsset({ sea, key: `admin/${rel}`, res })) return;
      sendSeaAsset({ sea, key: "admin/index.html", res });
    });
    return;
  }

  const devProxyUrl = process.env.TOVU_ADMIN_DEV_PROXY_URL;
  if (devProxyUrl) {
    const delegate = createDevProxyRequestHandler<Response>({ devProxyUrl, basePath: "/admin", writeFailure: writeDevProxyFailure });
    app.all(["/admin", "/admin/*"], requireLocalAdmission, (req, res) => {
      forwardWithoutCookie({ req, forward: () => delegate(req, res) });
    });
    return;
  }

  if (existsSync(indexHtml)) {
    app.use("/admin", express.static(distDir));
    app.get("/admin/*", (_req, res) => {
      res.sendFile(indexHtml);
    });
    return;
  }

  app.get(["/admin", "/admin/*"], (_req, res) => {
    res
      .status(503)
      .type("html")
      .send(
        // Vite's dev server has been HTTPS-only (mkcert) since HTTP/2 landed there (51c59f5c) —
        // a plain http:// link here would fail to connect, same class of bug this whole change
        // fixes for `apps/admin/src/lib/site-url.ts`'s dev fallback.
        "<h1>Admin shell not built</h1><p>Run <code>npm run build</code> in <code>apps/admin</code>, or use the Vite dev server (<a href='https://localhost:5173'>localhost:5173</a>).</p>"
      );
  });
}
