import type { Express } from "express";

export function applySiteHttpBaseline(
  { app }: { app: Express },
  { shouldSetPageHeaders = () => true }: {
    shouldSetPageHeaders?: (input: { path: string }) => boolean;
  } = {},
): void {
  app.disable("x-powered-by");
  app.use(function siteBaselineHeaders(req, res, next) {
    if (shouldSetPageHeaders({ path: req.path })) {
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    next();
  });
}
