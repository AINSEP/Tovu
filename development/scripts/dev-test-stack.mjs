/**
 * @file The isolated test-stack profile of the dev launcher: `node development/scripts/dev.mjs
 * --test-stack` (`npm run test:stack`).
 *
 * A test stack must never serve the owner's site. The repo `.env` pins the owner's `TOVU_SITE` and
 * `TOVU_PUBLIC_URL`, and a shell export can pin the same selection, so this profile masks every
 * inherited site-selection, site-storage, site-identity and daemon-origin variable and supplies the
 * stack's own:
 *
 * - its own disposable site: `dev.mjs` passes a scratch root under `.generated/test-stack`, and
 *   `dev-sites-home.mjs` initializes `sites/tovu-scratch` inside it on first use;
 * - its own ports (3002 API / 5174 admin Vite / 4320 agent daemon), clear of the owner's
 *   3000/5173/4319 defaults; an explicitly exported port still wins, as everywhere in dev;
 * - loopback bind plus local owner sign-in, so tools such as
 *   `development/scripts/seed-stress-ashgrove.mjs` can act as the owner;
 * - the site switcher OFF: a switch rewrites the repo `.env`, which a test stack must never do.
 *
 * `dev.mjs` also skips the repo-root `.env` load in this mode, so provider keys (`GEMINI_API_KEY`,
 * …) come from the shell when a run needs real models. Never write owner values into a stack: the
 * profile deletes them instead of copying them anywhere.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import { devSitesHome, isInitializedDevSite } from "./dev-sites-home.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");
export const TEST_STACK_SCRATCH_ROOT = path.join(repoRoot, ".generated", "test-stack");

/**
 * Every inherited variable that can point the stack at the owner's site, stores or identity.
 * Grouped the way `.env.example` groups them: selection, storage, installed stores, public origin
 * and key. Ports and provider keys are deliberately absent: those are the operator's explicit
 * choices and stay inherited.
 */
export const TEST_STACK_MASKED_ENV_KEYS = [
  // Site selection and catalog.
  "TOVU_SITE", "TOVU_SITE_DIR", "TOVU_SITES_HOME", "TOVU_SITE_ROOTS", "TOVU_DESKTOP_USER_DATA_DIR",
  // Site databases and storage folders.
  "TOVU_CONTENT_DB", "TOVU_CHAT_DB", "TOVU_DATABASE_JOURNAL_DB", "TOVU_DB", "TOVU_PG_SOCKET",
  "TOVU_MEDIA_UPLOADS_DIR", "TOVU_CHAT_ATTACHMENTS_DIR", "TOVU_THEMES_DIR", "TOVU_EXPORT_DIR",
  "TOVU_PUBLISH_DIR", "TOVU_SOURCE_CONTROL_EXPORT_DIR",
  // Installed plugin/skill stores.
  "TOVU_PLUGINS_DIR", "TOVU_AGENT_PLUGINS_DIR", "TOVU_SKILLS_DIR", "TOVU_BUNDLED_AGENT_PLUGINS_DIR",
  // A daemon origin pinned by another stack would redirect this one's assistant traffic.
  "JINI_AGENT_DAEMON_URL",
  // Public origin and the key protecting the owner's stored credentials.
  "TOVU_PUBLIC_URL", "TOVU_SITE_KEY",
];

/**
 * Env entries the test stack applies over the inherited environment. A `undefined` entry means
 * "delete": the owner's value must not reach the stack, and an empty string would still be read as
 * a configured value by path resolvers.
 *
 * @param {{env?: Record<string, string | undefined>}} [input] inherited environment.
 * @param {{port?: number, adminPort?: number, daemonPort?: number}} [options] defaults for ports
 *   the operator did not set.
 * @returns {Record<string, string | undefined>} entries to assign (or delete) before boot.
 * @complexity O(k) for the fixed masked-key list; O(1) otherwise.
 */
export function testStackEnv({ env = process.env } = {}, { port = 3002, adminPort = 5174, daemonPort = 4320 } = {}) {
  return {
    ...Object.fromEntries(TEST_STACK_MASKED_ENV_KEYS.map((key) => [key, undefined])),
    PORT: env.PORT ?? String(port),
    TOVU_ADMIN_DEV_PORT: env.TOVU_ADMIN_DEV_PORT ?? String(adminPort),
    JINI_AGENT_DAEMON_PORT: env.JINI_AGENT_DAEMON_PORT ?? String(daemonPort),
    // Never inherit the ordinary dev launcher's LAN preview bind with passwordless sign-in.
    TOVU_HOST: "127.0.0.1",
    TOVU_DEV_OWNER_SIGNIN: "1",
    TOVU_ENABLE_SITE_SWITCHER: "0",
  };
}

/**
 * Apply {@link testStackEnv} to `env` in place, deleting masked keys rather than blanking them.
 *
 * @param {{env: Record<string, string | undefined>}} required environment to mutate (the launcher's
 *   own `process.env`, before any port or site constant is read from it).
 * @param {{port?: number, adminPort?: number, daemonPort?: number}} [options] forwarded to
 *   {@link testStackEnv}.
 * @returns The same `env` object, for chaining.
 * @complexity O(k) for the fixed masked-key list.
 */
export function applyTestStackEnv({ env }, options = {}) {
  for (const [key, value] of Object.entries(testStackEnv({ env }, options))) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function leaseError({ code, message }) {
  return Object.assign(new Error(`[${code}] ${message}`), { code });
}

function resolveTestStackRecord({ token }) {
  const sites = path.join(TEST_STACK_SCRATCH_ROOT, "sites");
  const dir = path.join(sites, "tovu-scratch");
  if (!isInitializedDevSite({ path: dir })) {
    throw leaseError({ code: "TEST_STACK_UNINITIALIZED", message: "Scratch site is unavailable. Run npm run test:stack to initialize it." });
  }
  if (realpathSync(dir) !== dir) {
    throw leaseError({ code: "TEST_STACK_REDIRECTED", message: "The test site directory was redirected." });
  }
  const env = {
    TOVU_SITE_DIR: dir, TOVU_SITES_HOME: sites, TOVU_SITE_ROOTS: sites,
    TOVU_DESKTOP_USER_DATA_DIR: path.join(TEST_STACK_SCRATCH_ROOT, "profile"),
  };
  const { running } = devSitesHome({ repoRoot }, { env });
  if (!running?.port || running.app !== "Web" || (token && running.token !== token)) {
    throw leaseError({ code: "TEST_STACK_NOT_RUNNING", message: "No matching live test stack. Start npm run test:stack." });
  }
  return running;
}

/** Resolve the loopback origin for this checkout's initialized scratch site. */
export function testStackLease({ base }, { token } = {}) {
  const running = resolveTestStackRecord({ token });
  // Pin the IPv4 listener. The same port on ::1 could belong to an unrelated localhost server.
  const origin = new URL(`${running.scheme}://127.0.0.1:${running.port}`).origin;
  const advertised = new URL(`${running.scheme}://localhost:${running.port}`).origin;
  if (base !== undefined && base !== origin && base !== advertised) {
    throw leaseError({ code: "TEST_STACK_ORIGIN_MISMATCH", message: `The requested origin does not match the test stack at ${origin}.` });
  }
  return { origin, token: running.token };
}

/** Advertise seeding only for a ready, persistent stack with a matching live record. */
export function reportTestStackStartup({ selectedSite, scheme, apiPort, vitePort }, { log = console.log, warn = console.warn } = {}) {
  const base = `${scheme}://localhost:${apiPort}`;
  if (selectedSite.dbPath === ":memory:") {
    warn("[TEST_STACK_DEGRADED] Test stack is running in memory. Restart after scratch initialization is available to seed it.");
    return;
  }
  let lease;
  try {
    lease = testStackLease({ base: new URL(base).origin });
  } catch (error) {
    warn(`tovu dev: cannot verify this checkout's disposable test stack. ${error.message}`);
    return;
  }
  log(`tovu dev: test stack API ${base} (admin Vite ${vitePort}); site ${selectedSite.dir}`);
  log(`tovu dev: seed it with: node development/scripts/seed-stress-ashgrove.mjs --base ${lease.origin}`);
}
