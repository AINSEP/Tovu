/**
 * @file npm's JavaScript entrypoint for dev scripts that must also work run directly with `node`.
 *
 * `npm run …` exports `npm_execpath` (npm's own CLI file), and callers such as
 * `stage-selected-agent-plugin-assets.ts` invoke that file as `node <npmCli> pack …`. A script run
 * as plain `node development/scripts/dev.mjs` gets no such variable, so dev could not compose its
 * bundled agent plugins even though npm is installed beside Node. npm ships with Node itself:
 * `<node root>/lib/node_modules/npm` on POSIX and `<node root>/node_modules/npm` on Windows.
 */
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * @param {{env?: Record<string, string | undefined>, execPath?: string, platform?: string}} [input]
 *   `env` is read for an npm-launched process; the other two default to this process.
 * @param {{exists?: (file: string) => boolean}} [deps]
 * @returns {string | undefined} npm's CLI entrypoint, or undefined when none can be located.
 * @complexity O(1): one env read and at most one existence check.
 */
export function resolveNpmCliEntrypoint(
  { env = process.env, execPath = process.execPath, platform = process.platform } = {},
  { exists = existsSync } = {},
) {
  if (env.npm_execpath) return env.npm_execpath;
  // The platform's own path rules, so the Windows layout is testable from any host.
  const paths = platform === "win32" ? path.win32 : path.posix;
  const nodeRoot = paths.dirname(execPath);
  const candidate = platform === "win32"
    ? paths.join(nodeRoot, "node_modules", "npm", "bin", "npm-cli.js")
    : paths.join(nodeRoot, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  const normalized = paths.normalize(candidate);
  return exists(normalized) ? normalized : undefined;
}
