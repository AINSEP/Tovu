import type { PlaywrightLike } from "@jini-ai/observability/web-evidence/playwright";
import { chromium } from "playwright";

/** @file Playwright costs about 100 MB of memory once loaded, so only `playwright-loader.ts` may
 * import this file, and only when a page is really opened. */

/** Fit the native module to Jini's evidence port, forwarding its Chromium/Chrome selection and
 * security launch options. The plain import checks it against that port without a cast. */
export function adaptPlaywrightChromium(): PlaywrightLike {
  return {
    chromium: {
      launch: async (options) => {
        const { args, ...launchOptions } = options ?? {};
        const browser = await chromium.launch({ ...launchOptions, ...(args === undefined ? {} : { args: [...args] }) });
        return {
          newContext: async (contextOptions) => {
            const context = await browser.newContext(contextOptions);
            return {
              newPage: () => context.newPage(),
              // Playwright returns a Disposable; the evidence port only awaits registration.
              route: async (pattern, handler) => { await context.route(pattern, handler); },
              cookies: () => context.cookies(),
              routeWebSocket: async (pattern, handler) => { await context.routeWebSocket(pattern, handler); },
              close: () => context.close(),
            };
          },
          close: () => browser.close(),
        };
      },
    },
  };
}
