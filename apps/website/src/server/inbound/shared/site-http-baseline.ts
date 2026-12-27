import type { Express } from "express";
import type { Clock } from "@jini-ai/core/primitives";
import { createRateLimiter, resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";

export function applySiteHttpBaseline(
  { app, clock }: { app: Express; clock: Clock },
  { maxRequests = 1200, shouldSetPageHeaders = () => true }: {
    maxRequests?: number; shouldSetPageHeaders?: (input: { path: string }) => boolean;
  } = {},
): void {
  const limiter = createRateLimiter({ clock, profile: { windowSeconds: 60, max: maxRequests, burst: 0 } });
  app.disable("x-powered-by");
  app.use(function siteBaselineHeaders(req, res, next) {
    if (shouldSetPageHeaders({ path: req.path })) {
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    next();
  });
  app.use(function siteRequestQuota(req, res, next) {
    void limiter.check({ key: resolveClientIp(req) }).then((verdict) => {
      // Preserve stricter route-level quotas for traffic below the site-wide ceiling.
      if (verdict.allowed) {
        next();
        return;
      }
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Retry-After", String(verdict.retryAfterSeconds));
      res.status(429).json({ error: "Too many requests. Try again later.", code: "RATE_LIMIT_EXCEEDED" });
    }).catch(next);
  });
}
