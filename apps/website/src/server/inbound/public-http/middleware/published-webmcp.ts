import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { failureReporterOf, reportServerFailure } from "../../shared/failure-recording.js";
import { publishVisitorPage } from '#src/features/theme/visitor-publication';
import type { Express, Request, Response, NextFunction } from 'express';
import { injectPublishedWebMcp } from '#src/features/webmcp/published-html';
import { stripDeveloperComments } from '#src/platform/html/published-developer-comments';

/** A single response seam covers static-theme, templated and HTML-format pages,
 * product pages and the local app used by static export. Strip authoring comments here after
 * all tiers have rendered, including themed errors. WebMCP applies only to successful pages. */
export function applyPublishedWebMcp(
  { app, readEnabled, allowsVisitorPublication, workspaceId }: { app: Express; workspaceId?: string; readEnabled: () => Promise<boolean>; allowsVisitorPublication?: (args: { path: string }) => Promise<boolean> },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): void {
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    // Both theme mounts serve a theme's raw files (the preview one by revision): never a published page.
    if (!['GET', 'HEAD'].includes(req.method) || /^\/(?:admin|api|theme-assets|theme-preview-assets|assets)(?:\/|$)/.test(req.path)) {
      next(); return;
    }
    const isStaticExport = req.get('x-tovu-static-export') === '1';
    let enabled = false;
    // The export marker is scoped to the crawl request, just like the visitor-chat opt-out.
    // Disable before injection; the same owner also removes native form-tool annotations.
    try { enabled = !isStaticExport && await readEnabled(); }
    catch (error) {
      reportServerFailure({ error, operation: 'published-webmcp.enabled' }, { reporter: reporter ?? failureReporterOf({ res }) });
    }
    const send = res.send;
    res.send = function (body: unknown): Response {
      if (typeof body !== 'string') return send.call(this, body);
      const type = String(res.getHeader('content-type') ?? '');
      const htmlType = type.includes('text/html') || (!type && /^\s*(?:<!doctype html|<html\b)/i.test(body));
      if (!htmlType) return send.call(this, body);
      const stripped = stripDeveloperComments({ html: body });
      if (res.statusCode >= 400) return send.call(this, stripped);
      const html = injectPublishedWebMcp({ html: stripped, enabled });
      // Read authoritative content only when the rendered page actually contains the widget.
      if (allowsVisitorPublication && !isStaticExport && html.includes('tovu-site-assistant-root')) {
        void Promise.resolve().then(() => allowsVisitorPublication({ path: req.path })).catch(error => {
          reportServerFailure({ error, operation: 'published-webmcp.publication' }, { reporter: reporter ?? failureReporterOf({ res }) });
          return false;
        }).then(allowed => {
          const published = allowed ? publishVisitorPage({ html, path: req.path, workspaceId }) : html;
          send.call(this, published);
        }).catch(next);
        return this;
      }
      return send.call(this, html);
    };
    next();
  });
}
