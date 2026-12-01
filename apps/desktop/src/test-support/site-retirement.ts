import type { SiteRetirementPort } from "../site-retirement.ts";

/** Records nothing: a test double for handlers that never reach the erase arm. Never bound in production. */
export const NO_RETIREMENT: SiteRetirementPort = Object.freeze({
  capture: () => null,
  absence: () => "unknown" as const,
  append: () => {},
  invalidate: () => {},
});

