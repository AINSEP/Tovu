import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

/**
 * The RemixIcon stylesheet and its font, served as `/site-chat/<name>` beside the bundle. The
 * stylesheet names the font relatively (`./remixicon.woff2`), so both keep these exact names.
 */
export const REMIXICON_ASSETS = ["remixicon.css", "remixicon.woff2"] as const;

const require = createRequire(import.meta.url);

/** Copies `@jini-ai/ui`'s own two files into `dist/`, unhashed; see `src/remixicon-override.ts`. */
export const emitRemixIconAssets: Plugin = {
  name: "tovu:emit-remixicon-assets",
  apply: "build",
  generateBundle() {
    for (const fileName of REMIXICON_ASSETS) {
      this.emitFile({ type: "asset", fileName, source: readFileSync(require.resolve(`@jini-ai/ui/${fileName}`)) });
    }
  },
};
