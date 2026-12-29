/**
 * @file What tools need to act on the scratch stack (`npm run dev:scratch`): proof that a local
 * server really is this checkout's disposable site, and the startup line that says how to seed it.
 *
 * The proof is the live running record inside the checkout's own scratch site folder
 * (`dev-sites-home.mjs`). A port number alone proves nothing: any local server can hold it.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import { devSitesHome, isInitializedDevSite, scratchSiteRoot } from "./dev-sites-home.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

function leaseError({ code, message }) {
  return Object.assign(new Error(`[${code}] ${message}`), { code });
}

function resolveScratchRecord({ token, scratchRoot }) {
  const root = scratchSiteRoot({ repoRoot }, { scratchRoot });
  const sites = path.join(root, "sites");
  const dir = path.join(sites, "tovu-scratch");
  if (!isInitializedDevSite({ path: dir })) {
    throw leaseError({ code: "SCRATCH_STACK_UNINITIALIZED", message: "Scratch site is unavailable. Run npm run dev:scratch to initialize it." });
  }
  // The temp folder itself may be a link (macOS); nothing below it may be.
  const expected = path.join(realpathSync(path.dirname(root)), path.basename(root), "sites", "tovu-scratch");
  if (realpathSync(dir) !== expected) {
    throw leaseError({ code: "SCRATCH_STACK_REDIRECTED", message: "The scratch site directory was redirected." });
  }
  const env = {
    TOVU_SITE_DIR: dir, TOVU_SITES_HOME: sites, TOVU_SITE_ROOTS: sites,
    TOVU_DESKTOP_USER_DATA_DIR: path.join(root, "profile"),
  };
  const { running } = devSitesHome({ repoRoot }, { env });
  if (!running?.port || running.app !== "Web" || (token && running.token !== token)) {
    throw leaseError({ code: "SCRATCH_STACK_NOT_RUNNING", message: "No matching live scratch stack. Start npm run dev:scratch." });
  }
  return running;
}

/**
 * Resolve the loopback origin for this checkout's live scratch site.
 * @param {{base?: string}} required Origin the caller intends to use; must match when given.
 * @param {{token?: string, scratchRoot?: string}} [optional] `token` pins one server run.
 * @returns {{origin: string, token: string}}
 * @throws A coded `SCRATCH_STACK_*` error when the scratch server cannot be confirmed.
 */
export function scratchStackLease({ base }, { token, scratchRoot } = {}) {
  const running = resolveScratchRecord({ token, scratchRoot });
  // Pin the IPv4 listener. The same port on ::1 could belong to an unrelated localhost server.
  const origin = new URL(`${running.scheme}://127.0.0.1:${running.port}`).origin;
  const advertised = new URL(`${running.scheme}://localhost:${running.port}`).origin;
  if (base !== undefined && base !== origin && base !== advertised) {
    throw leaseError({ code: "SCRATCH_STACK_ORIGIN_MISMATCH", message: `The requested origin does not match the scratch stack at ${origin}.` });
  }
  return { origin, token: running.token };
}

/**
 * Advertise seeding only for a persistent stack with a matching live record, and only with a
 * command that can work: without owner sign-in the seed script has no way to get a session.
 */
export function reportScratchStackStartup(
  { selectedSite, scheme, apiPort, ownerSignin },
  { log = console.log, warn = console.warn, scratchRoot } = {},
) {
  if (selectedSite.dbPath === ":memory:") {
    warn("[SCRATCH_STACK_DEGRADED] Scratch stack is running in memory. Restart after scratch initialization is available to seed it.");
    return;
  }
  let lease;
  try {
    lease = scratchStackLease({ base: new URL(`${scheme}://localhost:${apiPort}`).origin }, { scratchRoot });
  } catch (error) {
    warn(`tovu dev: cannot verify this checkout's scratch stack. ${error.message}`);
    return;
  }
  if (!ownerSignin) {
    log("tovu dev: to seed this scratch stack without a session cookie, restart with TOVU_DEV_OWNER_SIGNIN=1.");
    return;
  }
  log(`tovu dev: seed it with: node development/scripts/seed-stress-ashgrove.mjs --base ${lease.origin}`);
}
