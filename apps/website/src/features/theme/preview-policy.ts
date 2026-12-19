import { escapeRegExpLiteral } from "./literal-regexp.js";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";

const RESERVED_PREVIEW_PATH = new RegExp(`^/(?:${[...RESERVED_SEGMENTS].map((text) => escapeRegExpLiteral({ text })).join("|")})(?:/|$)`, "i");

export function isReservedThemePreviewPath(
  { pathname }: { pathname: string },
  _optional: Record<string, never> = {},
): boolean {
  return RESERVED_PREVIEW_PATH.test(pathname);
}
