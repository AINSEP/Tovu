import type { ThemeCanvasPort, ThemeTokens } from "@jini-ai/admin/pages/hooks/theme-canvas-port.hooks";
import { ThemeServerResponseError } from "../../hooks/theme-canvas-dependencies.hooks";

/** Seed state for {@link createFakeThemeCanvasPort}. Keyed by URL so one fake can answer the theme's
 *  required `tokens.json` and its optional `tokens.light.json` differently — including "the light one
 *  404s", which is a supported real-world case, not an error. `templatesByUrl` is the same idea for
 *  template markup fetches. */
interface FakeThemeCanvasPortOptions {
  tokensByUrl?: Record<string, ThemeTokens>;
  templatesByUrl?: Record<string, string>;
}

/**
 * An in-memory {@link ThemeCanvasPort} for tests — "every port gets a fake" (see
 * `theme-pages-dependencies.hooks.ts`). Any URL absent from `tokensByUrl`/`templatesByUrl` rejects
 * with a 404, matching what the real port does for a file the theme does not ship.
 */
export function createFakeThemeCanvasPort(options: FakeThemeCanvasPortOptions = {}, _options = {}): ThemeCanvasPort {
  return {
    async fetchThemeTokens({ url }: { url: string }) {
      const tokens = options.tokensByUrl?.[url];
      if (!tokens) throw new ThemeServerResponseError({ status: 404 });
      return tokens;
    },
    async fetchTemplateMarkup({ url }: { url: string }) {
      const markup = options.templatesByUrl?.[url];
      if (markup === undefined) throw new ThemeServerResponseError({ status: 404 });
      return markup;
    },
    // No-op in the fake — nothing to warm in-memory, and no real `fetch` to spy-guard against (see the
    // real port's own doc). Tests that need to assert this was called use `vi.spyOn(port, ...)`.
    async warmStylesheet() {},
  };
}
