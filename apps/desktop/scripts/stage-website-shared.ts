/**
 * Stage the `apps/website/src` modules the desktop shell imports into
 * `apps/desktop/staging/website-shared/`, which `electron-builder.yml` ships as `extraResources`
 * at `Contents/Resources/website/`.
 *
 * ## Why
 *
 * Shell files import shared website code by relative path (e.g. `src/tovu-server.ts` ->
 * `../../website/src/server/runtime/boot/startup-secrets.ts`). In the checkout that resolves to
 * `apps/website/src/...`. Packaged, the shell lives in `Resources/app.asar/src/`, so the same
 * specifier resolves to `Resources/website/src/...`, which held nothing: desktop 0.1.21's first
 * package failed `smoke-native` with ERR_MODULE_NOT_FOUND for every such import.
 *
 * Staging each imported file at that path keeps the specifiers unchanged in dev and packaged alike.
 * Modules under `Resources/website/` have no `node_modules` ancestor for bare imports. Bundle their
 * other dependencies and point Jini imports at package files in app.asar or the server payload.
 * The output keeps the `.ts` name the importers use; esbuild's JavaScript is valid input for
 * Node's type stripping.
 *
 * Discovery is a scan of the shell's own sources, so a new shared import is staged without
 * touching this file.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEBSITE_ROOT = path.resolve(DESKTOP_ROOT, "..", "website");
const requestedOutDir = process.argv[2];
const OUT_DIR = requestedOutDir ? path.resolve(requestedOutDir) : path.join(DESKTOP_ROOT, "staging", "website-shared");
const SHARED_SPECIFIER = /["']((?:\.\.\/)+website\/src\/[^"']+)["']/g;

/** Shell source files: what ships in app.asar and can import website code. */
function shellSources({ dir }: { dir: string }, _options = {}): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...shellSources({ dir: abs }));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(abs);
  }
  return found;
}

/** Website files the shell imports, as absolute paths. */
function sharedImports({ files }: { files: readonly string[] }, _options = {}): string[] {
  const shared = new Set<string>();
  for (const file of files) {
    for (const match of fs.readFileSync(file, "utf8").matchAll(SHARED_SPECIFIER)) {
      const target = path.resolve(path.dirname(file), match[1]!);
      if (target.startsWith(WEBSITE_ROOT + path.sep) && fs.existsSync(target)) shared.add(target);
    }
  }
  return [...shared].sort();
}

const require = createRequire(import.meta.url);
const JINI_IMPORT = /^@jini-ai\//;
const JINI_INSTALL_SEGMENT = `${path.sep}node_modules${path.sep}@jini-ai${path.sep}`;
const shellDependencies = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf8")).dependencies as Record<string, string>;

/** Resolve the installed package's exports before converting to a relative packaged specifier. */
function bindPackagedJini({ outputFile, resources }: { outputFile: string; resources: string }, _options = {}): Plugin {
  return {
    name: "packaged-jini",
    setup(builder) {
      builder.onResolve({ filter: JINI_IMPORT }, ({ path: specifier, kind }) => {
        const installed = kind === "require-call" || kind === "require-resolve"
          ? require.resolve(specifier)
          : fileURLToPath(import.meta.resolve(specifier));
        const scope = installed.lastIndexOf(JINI_INSTALL_SEGMENT);
        // A linked checkout has no packaged equivalent. Let staging fail before shipping an invalid path.
        if (scope < 0) throw new Error(`Not an installed Jini package: ${specifier}`);
        const packagePath = installed.slice(scope + JINI_INSTALL_SEGMENT.length);
        const packageName = `@jini-ai/${packagePath.split(path.sep)[0]}`;
        // Server-only packages used by the shared modules are already shipped in the site payload.
        const owner = Object.hasOwn(shellDependencies, packageName) ? "app.asar" : "tovu";
        const target = path.join(resources, owner, "node_modules", "@jini-ai", packagePath);
        return { path: path.relative(path.dirname(outputFile), target).split(path.sep).join("/"), external: true };
      });
    },
  };
}

const sources = [...shellSources({ dir: path.join(DESKTOP_ROOT, "src") }), ...shellSources({ dir: path.join(DESKTOP_ROOT, "bin") })];
const entryPoints = sharedImports({ files: sources });
// Only the standard staging directory is safe to replace. An explicit scratch output must be new.
if (!requestedOutDir) fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: !requestedOutDir });
// No package.json sits above Resources/website, so Node would otherwise pick a module type from
// whatever package.json happens to enclose the install location.
fs.writeFileSync(path.join(OUT_DIR, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
const resources = path.dirname(OUT_DIR);
// The relative path back to the Resources root depends on each entry's depth under Resources/website.
await Promise.all(entryPoints.map((entry) => {
  const outfile = path.join(OUT_DIR, path.relative(WEBSITE_ROOT, entry));
  return build({
    entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning",
    plugins: [bindPackagedJini({ outputFile: outfile, resources })],
    // Inlined CommonJS dependencies call `require` for Node built-ins; ESM has none without this.
    banner: { js: 'import { createRequire as __tovuCreateRequire } from "node:module"; const require = __tovuCreateRequire(import.meta.url);' },
  });
}));
console.log(`stage-website-shared: bundled ${entryPoints.length} module(s) -> ${path.relative(DESKTOP_ROOT, OUT_DIR)}`);
for (const entry of entryPoints) console.log(`  ${path.relative(WEBSITE_ROOT, entry)}`);
