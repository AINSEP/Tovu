import { createRenderBrowserPool, openPlaywrightRenderBrowser, PUBLIC_RENDER_LAUNCH_OPTIONS } from "@jini-ai/observability/web-evidence/playwright";
import { playwrightModuleLoader } from "#src/platform/headless-browser/playwright-loader";

export function createPublicBrowserPool(_required = {}, _optional = {}) {
  return createRenderBrowserPool({
    launch: async () => {
      const result = await openPlaywrightRenderBrowser({}, {
        moduleLoader: playwrightModuleLoader,
        launchOptions: {
          ...PUBLIC_RENDER_LAUNCH_OPTIONS, chromiumSandbox: false, // The production container composition explicitly permits unsandboxed Chromium.
        },
      });
      if (!result.available) throw new Error(result.reason);
      return result.browser;
    },
  }, { maxConcurrent: 2 });
}
