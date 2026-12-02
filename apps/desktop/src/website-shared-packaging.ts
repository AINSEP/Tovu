import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** The sibling Resources/website tree must use the shell's Jini module instances. */
export const WEBSITE_SHARED_EXTERNALS = ["@jini-ai/*"];

/** Esbuild's module comments expose an accidentally inlined second Jini copy.
 * Check the shipped resource tree as well as the bundler setting.
 * @complexity O(bytes) in the staged website files.
 */
export function assertWebsiteSharedJiniExternal({ websiteRoot }: { websiteRoot: string }, _optional = {}): void {
  for (const entry of readdirSync(websiteRoot, { withFileTypes: true })) {
    const file = path.join(websiteRoot, entry.name);
    if (entry.isDirectory()) assertWebsiteSharedJiniExternal({ websiteRoot: file });
    else if (/\.(?:ts|[cm]?js)$/.test(entry.name) && /\/\/[^\r\n]*node_modules\/@jini-ai\//.test(readFileSync(file, "utf8"))) {
      throw new Error("Jini code was bundled into the shared website files. Stage them again with Jini packages external.");
    }
  }
}

/** Resources/website has no node_modules ancestor. Resolve its Jini imports from app.asar,
 * preserving Node's import/require conditions instead of choosing an export with require.resolve.
 * @complexity O(1) per resolution.
 */
export function registerWebsiteSharedJiniResolution(
  { appRoot, websiteRoot }: { appRoot: URL; websiteRoot: URL }, _optional = {},
) {
  const parentURL = new URL("package.json", appRoot).href;
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const sharedJini = specifier.startsWith("@jini-ai/") && context.parentURL?.startsWith(websiteRoot.href);
      return nextResolve(specifier, sharedJini ? { ...context, parentURL } : context);
    },
  });
}
