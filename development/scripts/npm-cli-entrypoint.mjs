/** Select npm's JavaScript CLI for staging, whose pack flags are npm-specific. */
import { existsSync } from "node:fs";
import path from "node:path";

/** @param {{filename: string | undefined}} input */
function isNpmCliScript({ filename }) {
  return typeof filename === "string" && /(?:^|[\\/])npm-cli\.[cm]?js$/i.test(filename);
}

/** @param {{execPath: string, platform: string}} input */
function bundledNpmCli({ execPath, platform }) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const nodeRoot = paths.dirname(execPath);
  return platform === "win32"
    ? paths.join(nodeRoot, "node_modules", "npm", "bin", "npm-cli.js")
    : paths.join(nodeRoot, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

/**
 * Prefer npm's own exported CLI. Other package managers and native launchers
 * fall back to the npm installed alongside Node.
 * @param {{env?: Record<string, string | undefined>, execPath?: string, platform?: string}} [input]
 * @param {{exists?: (file: string) => boolean}} [deps]
 * @returns {string | undefined}
 */
export function resolveNpmCliEntrypoint(
  { env = process.env, execPath = process.execPath, platform = process.platform } = {},
  { exists = existsSync } = {},
) {
  if (isNpmCliScript({ filename: env.npm_execpath })) return env.npm_execpath;
  const candidate = bundledNpmCli({ execPath, platform });
  return exists(candidate) ? candidate : undefined;
}
