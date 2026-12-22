import { describeSiteBinding } from "#src/platform/site-dir/index";

/**
 * The site in-memory route deps read and write under. The test preload names a throwaway folder in
 * `TOVU_MEMORY_SITE_DIR`, so a test never reads the developer's own site (or writes exports and
 * uploads into it). An explicit `TOVU_SITE_DIR` still wins, and with neither set this is the
 * process's own site.
 */
export function describeMemorySiteBinding(_required = {}, optional: { env?: NodeJS.ProcessEnv } = {}) {
  const env = optional.env ?? process.env;
  const binding = describeSiteBinding({ env });
  const dir = env.TOVU_MEMORY_SITE_DIR;
  return env.TOVU_SITE_DIR === undefined && dir !== undefined ? { ...binding, dir } : binding;
}
