import type { PlaywrightLike } from "@jini-ai/observability/web-evidence/playwright";

/** Resolve the optional browser module from Tovu, including when Jini is linked from another repo.
 * Playwright is loaded on first use: at boot it would add about 100 MB to every site server. */
export const playwrightModuleLoader = {
  // Jini can still report a missing browser as unavailable evidence.
  load: async (_required: { moduleName: string }): Promise<PlaywrightLike> => {
    const { adaptPlaywrightChromium } = await import("./playwright-chromium.js");
    return adaptPlaywrightChromium();
  },
};


/** Dynamic so a deployment without Playwright gets a rejected capture, not a boot failure. */
export async function importPlaywrightChromium(): Promise<{ launch(options: Record<string, unknown>): Promise<unknown> }> {
  const { chromium } = await playwrightModuleLoader.load({ moduleName: "playwright" });
  return chromium as unknown as { launch(options: Record<string, unknown>): Promise<unknown> };
}
