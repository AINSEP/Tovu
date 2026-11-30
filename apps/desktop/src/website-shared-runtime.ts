/** Tovu's resource layout: website bundles beside app.asar use the shell's package instances. */
import path from "node:path";
import { realpathSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

interface WebsiteRuntimePaths { appPath: string; resourcesPath: string }

/** Only shared package imports from the staged website change parent; relative files stay put. */
export function websiteSharedParent(
  { fromFile, specifier, appPath, resourcesPath }: WebsiteRuntimePaths & { fromFile: string; specifier: string },
  _optional = {},
): string {
  if (!/^@(?:jini-ai|tovu)\//.test(specifier)) return fromFile;
  const relative = path.relative(path.join(resourcesPath, "website"), fromFile);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return fromFile;
  return path.join(appPath, "package.json");
}

/** Register before importing main: its static imports already reach Resources/website. */
export function installWebsiteSharedRuntime(required: WebsiteRuntimePaths, _optional = {}) {
  // Node canonicalizes import parents (e.g. /var -> /private/var on macOS).
  const paths = { appPath: realpathSync(required.appPath), resourcesPath: realpathSync(required.resourcesPath) };
  const fromApp = createRequire(path.join(paths.appPath, "package.json"));
  const appUrl = pathToFileURL(paths.appPath + path.sep).href;
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.parentURL?.startsWith("file:")) return nextResolve(specifier, context);
      const fromFile = fileURLToPath(context.parentURL);
      const parent = websiteSharedParent({ ...paths, fromFile, specifier });
      if (parent === fromFile) return nextResolve(specifier, context);
      const requireMode = context.conditions.includes("require");
      // require ignores a replaced parentURL and expects a disk path, not a file URL.
      // Resolve it first, preserving require export conditions and paths containing spaces.
      const target = requireMode ? fromApp.resolve(specifier) : specifier;
      const resolved = nextResolve(target, { ...context, parentURL: pathToFileURL(parent).href });
      // An ancestor development install must never conceal a missing packaged dependency.
      if (!resolved.url.startsWith(appUrl)) throw Object.assign(
        new Error(`Packaged website dependency ${specifier} is missing from the desktop archive. Reinstall Tovu.`),
        { code: requireMode ? "MODULE_NOT_FOUND" : "ERR_MODULE_NOT_FOUND" },
      );
      return resolved;
    },
  });
}
