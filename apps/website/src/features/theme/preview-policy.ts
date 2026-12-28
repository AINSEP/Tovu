import { escapeRegExp } from "@jini-ai/core/text";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";

const RESERVED_PREVIEW_PATH = new RegExp(`^/(?:${[...RESERVED_SEGMENTS].map((text) => escapeRegExp({ text })).join("|")})(?:/|$)`, "i");

export function isReservedThemePreviewPath(
  { pathname }: { pathname: string },
  _optional: Record<string, never> = {},
): boolean {
  return RESERVED_PREVIEW_PATH.test(pathname);
}
