import type { ThemeCanvasPort, ThemeTokens } from "@jini-ai/admin/pages/hooks/theme-canvas-port.hooks";

/**
 * @file The only place `use-theme-canvas-styling.hooks.ts` reaches the real network — see
 * `theme-canvas-port.hooks.ts` for why the split exists and why this wraps global `fetch` directly
 * instead of `lib/api`'s `api` client.
 */

export class ThemeServerResponseError extends Error {
  readonly status: number;

  constructor({ status }: { status: number }, _options = {}) {
    super(`the theme server responded with ${status}`);
    this.status = status;
  }
}

/** The live implementation — same status-check shape `apps/admin/src/components/TemplateSource/template-source-dependencies.hooks.ts` uses for
 *  the sibling `/theme-assets/...` fetch, with `.json()`/`.text()` chosen per what each method
 *  actually returns (a theme template's own markup has no reason to be valid JSON). */
export const defaultThemeCanvasPort: ThemeCanvasPort = {
  async fetchThemeTokens({ url }: { url: string }): Promise<ThemeTokens> {
    const res = await fetch(url);
    if (!res.ok) throw new ThemeServerResponseError({ status: res.status });
    return (await res.json()) as ThemeTokens;
  },
  async fetchTemplateMarkup({ url }: { url: string }): Promise<string> {
    const res = await fetch(url);
    if (!res.ok) throw new ThemeServerResponseError({ status: res.status });
    return res.text();
  },
  async warmStylesheet({ url }: { url: string }): Promise<void> {
    // Best-effort only — see `ThemeCanvasPort.warmStylesheet`'s own doc. Neither a non-OK response nor
    // a network failure is reported; the real `<link>` GrapesJS loads is what surfaces a genuinely
    // broken stylesheet URL, not this warm-up.
    try {
      await fetch(url);
    } catch {
      // Swallowed intentionally.
    }
  },
};
