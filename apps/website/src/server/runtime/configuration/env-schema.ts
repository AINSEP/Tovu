/**
 * @file The one Tovu boot environment schema.
 *
 * Each process (the website listener, the desktop shell, the agent daemon child) reads its own
 * field group exactly once, after its dotenv/explicit launch inputs resolve and before it opens a
 * listener, a store or a child process. Reads are strict: a present-but-invalid value stops boot
 * with an error that names the variable and never echoes its value. An unset value stays
 * `undefined`, so each entry keeps its own existing default rather than gaining a new one here.
 *
 * This module imports nothing from the website server, so a non-website process can load it.
 */
import { defineEnvSchema, readEnv } from "@jini-ai/core/config/env-schema";
import type { EnvValues, EnvVarField, EnvVars } from "@jini-ai/core/config/env-schema";

type HostEnvironment = Readonly<Record<string, string | undefined>>;

/** Any text, or unset. For names whose own caller already validates (or tolerates) the value. */
function optionalText({ description }: { description: string }, _optional = {}): EnvVarField<string | undefined> {
  return { description, parse: ({ raw }) => ({ ok: true, value: raw }) };
}

/**
 * A supplied listener port. `allowZero` is the daemon's explicit "allocate one for me" sentinel; the
 * website listener has no such sentinel, so a supplied fixed port there is `1..65535` only.
 */
function optionalPort({ description, allowZero }: { description: string; allowZero: boolean }, _optional = {}): EnvVarField<number | undefined> {
  const min = allowZero ? 0 : 1;
  return {
    description,
    parse: ({ raw }) => {
      if (raw === undefined) return { ok: true, value: undefined };
      const text = raw.trim();
      if (!/^\d+$/.test(text)) return { ok: false };
      const value = Number(text);
      return value >= min && value <= 65535 ? { ok: true, value } : { ok: false };
    },
  };
}

// Listener identity, child inheritance, and allowed origins are independent policies. So each
// process gets its own group, and look-alike names (`PORT` vs `JINI_AGENT_DAEMON_PORT`, `TOVU_HOST` vs
// `HOST`/`JINI_BIND_HOST`) are never unioned or aliased across groups.
const TOVU_ENV_GROUPS = {
  website: defineEnvSchema({ vars: {
    ANALYTICS_ROOT_KEY_SEED: optionalText({ description: "is the existing root seed for analytics identifiers." }),
    GEMINI_API_KEY: optionalText({ description: "is the existing provider credential used by the visitor assistant." }),
    NODE_ENV: optionalText({ description: "selects the runtime environment." }),
    TOVU_ADMIN_DEV_PROXY_URL: optionalText({ description: "is the development admin proxy origin." }),
    TOVU_AI_TRACE_PATH: optionalText({ description: "is the destination for an explicitly enabled development trace." }),
    TOVU_AI_TRACE_SCENARIO: optionalText({ description: "labels the development trace scenario." }),
    TOVU_BUILD_SHA: optionalText({ description: "identifies the build when no packaged runtime manifest does." }),
    TOVU_DESKTOP_CLI_PARENT_PID: optionalText({ description: "identifies the desktop process owning the CLI child." }),
    TOVU_DEV_SUPERVISOR_PID: optionalText({ description: "identifies the local development supervisor." }),
    TOVU_IMAGE_TAG: optionalText({ description: "identifies the running image build." }),
    TOVU_LOCAL_SITE_OWNER_PID: optionalText({ description: "identifies the process supervising this local site." }),
    TOVU_MEMORY_SITE_DIR: optionalText({ description: "is the storage root override for an ephemeral site." }),
    TOVU_PACKAGED_DESKTOP: optionalText({ description: "identifies a packaged desktop server process." }),
    TOVU_PUBLIC_URL: optionalText({ description: "is the configured public site origin." }),
    TOVU_PUBLISH_CONTENT_DEV_HOSTS: optionalText({ description: "declares additional publish hosts for development." }),
    TOVU_SHARE_PUBLIC_ORIGIN: optionalText({ description: "overrides the public origin used for share links." }),
    TOVU_SITE_ASSISTANT_BASE_URL: optionalText({ description: "is the visitor assistant endpoint override." }),
    TOVU_SITE_DIR: optionalText({ description: "is the resolved site directory supplied by a launcher." }),
    TOVU_SITE_KEY: optionalText({ description: "is the existing site encryption key override." }),
    TOVU_TEST_AGENT_OWNER_SIGNIN: optionalText({ description: "selects the test owner sign-in mode when that mode is available." }),
    TOVU_UPDATE_CANDIDATE_ROOT: optionalText({ description: "is the staged build whose migrations an update rehearses." }),
    TOVU_UPDATE_CREDENTIAL_LABEL: optionalText({ description: "names the saved hosting credential a hosted update deploys with." }),
    TOVU_UPDATE_FEED_URL: optionalText({ description: "is the configured update feed endpoint." }),
    TOVU_UPDATE_HOST: optionalText({ description: "selects the self-hosted update runtime when set to self-hosted." }),
    TOVU_UPDATE_ORIGIN: optionalText({ description: "is the https origin whose readiness proves a hosted update." }),
    TOVU_UPDATE_PLATFORM: optionalText({ description: "names the hosting provider a hosted update deploys to." }),
    TOVU_UPDATE_TARGET: optionalText({ description: "names the hosted service an update replaces." }),
    TOVU_VERSION: optionalText({ description: "is the runtime version supplied by the build." }),
    TOVU_VISITOR_TOOLS_POLICY: optionalText({ description: "selects the existing visitor tool policy." }),
    ADMIN_MCP_HTTP: optionalText({ description: "turns the read-only admin MCP endpoint off when set to off; it is on otherwise." }),
    PORT: optionalPort({ description: "must be a whole number from 1 to 65535 when set (the website listener port).", allowZero: false }),
    TOVU_START_AUTO_PORT: optionalText({ description: "is the launcher's explicit auto-port request; '1' turns it on." }),
    TOVU_HOST: optionalText({ description: "is the address the website listener binds to." }),
    TOVU_DB: optionalText({ description: "selects the content store; 'memory' means an ephemeral store." }),
    TOVU_CHAT_DB: optionalText({ description: "is the legacy chat database path." }),
    TOVU_CONTENT_DB: optionalText({ description: "is the content database path." }),
    TOVU_PLUGINS_DIR: optionalText({ description: "is the plugin install directory for an in-memory store." }),
    TOVU_DESKTOP_FAILURE_RECORDS: optionalText({ description: "is the installed failure-recording preference for this launch." }),
    TOVU_RUNNING_APP: optionalText({ description: "names the app that launched this server." }),
    // The Postgres client's own TLS-mode input; when the host sets it, a saved connection string is
    // kept exactly as given instead of gaining Tovu's preferred connection settings.
    PGSSLMODE: optionalText({ description: "is the Postgres client's TLS mode, set by the host." }),
    // OS plumbing the local OpenCode helper receives instead of this process's environment.
    PATH: optionalText({ description: "is the host's program search path." }),
    Path: optionalText({ description: "is the program search path under Windows' spelling." }),
    ComSpec: optionalText({ description: "is the Windows command interpreter supplied by the host." }),
  } }),
  // The desktop shell's own launch inputs. `TOVU_DESKTOP_PORT` pins the first own-server site's
  // listener, so it gets the website's fixed-port range; there is no zero sentinel here.
  desktop: defineEnvSchema({ vars: {
    TOVU_DESKTOP_FAILURE_RECORDS: optionalText({ description: "passes the installed failure-recording preference to a site child." }),
    TOVU_DESKTOP_SELFTEST: optionalText({ description: "turns on the desktop self-test when '1'." }),
    TOVU_DESKTOP_EMBEDDED_CHAT: optionalText({ description: "opts sites home into the embedded chat host when '1'." }),
    TOVU_DESKTOP_USER_DATA_DIR: optionalText({ description: "is the desktop profile directory override." }),
    TOVU_DESKTOP_PORT: optionalPort({ description: "must be a whole number from 1 to 65535 when set (the first desktop site's port).", allowZero: false }),
    TOVU_DESKTOP_CLI_MODE: optionalText({ description: "is 'source' or 'compiled'; any other value keeps the default." }),
    TOVU_DESKTOP_UI: optionalText({ description: "is 'runner' to open the sites home explicitly." }),
    TOVU_DESKTOP_URL: optionalText({ description: "is an origin to attach to instead of starting a server." }),
    TOVU_DESKTOP_SITE_DIR: optionalText({ description: "is the one site directory to open." }),
    TOVU_DESKTOP_SITE_DIRS: optionalText({ description: "is a comma-separated list of site directories to open." }),
    TOVU_DESKTOP_CLI_PARENT_PID: optionalText({ description: "identifies the desktop process owning the CLI child." }),
    TOVU_TARGET_ARCH: optionalText({ description: "is the architecture supplied when staging a desktop payload." }),
    TOVU_TARGET_PLATFORM: optionalText({ description: "is the platform supplied when staging a desktop payload." }),
  } }),
  daemon: defineEnvSchema({ vars: {
    ELECTRON_RUN_AS_NODE: optionalText({ description: "identifies an Electron process running as Node." }),
    SystemRoot: optionalText({ description: "is the Windows system directory supplied by the host." }),
    TOVU_WARM_CLAUDE: optionalText({ description: "controls prewarming the configured CLI." }),
    JINI_AGENT_DAEMON_PORT: optionalPort({ description: "must be 0 or a whole number from 1 to 65535 when set (the agent daemon port).", allowZero: true }),
    TOVU_AGENT_DAEMON_STANDALONE: optionalText({ description: "runs the agent daemon without a parent host when '1'." }),
    TOVU_AGENT_DAEMON_REGISTRY_PATH: optionalText({ description: "is the agent daemon registry file." }),
    // The daemon's origin policy only: the parent pins the resolved website listener here, and a
    // standalone daemon keeps the old `JINI_WEB_PORT` input (see `daemon-origin-policy.ts`).
    TOVU_SITE_LISTENER_ORIGIN: optionalText({ description: "is the website listener origin the parent host pinned." }),
    JINI_WEB_PORT: optionalText({ description: "is the website origin port a standalone agent daemon also treats as local." }),
    // The daemon's own trust inputs, read by its origin policy; distinct from the website's
    // `TOVU_ALLOWED_ORIGINS`/`TOVU_HOST`, so they are declared here and never aliased to them.
    JINI_ALLOWED_ORIGINS: optionalText({ description: "is the extra origins the agent daemon accepts." }),
    JINI_BIND_HOST: optionalText({ description: "is the host the agent daemon binds to." }),
  } }),
} as const;

type TovuBootScope = keyof typeof TOVU_ENV_GROUPS;
type GroupVars<S extends TovuBootScope> = (typeof TOVU_ENV_GROUPS)[S]["vars"];
export type TovuBootConfig<S extends TovuBootScope> = Readonly<EnvValues<GroupVars<S>>>;

/**
 * Read and validate one process's boot environment. Throws `EnvConfigError` (variable names and
 * what each must be, never values) when a supplied value is invalid.
 */
export function readTovuBootEnv<S extends TovuBootScope>(
  { env, scope }: { env: HostEnvironment; scope: S },
  _optional = {},
): TovuBootConfig<S> {
  const schema: Readonly<{ vars: EnvVars }> = TOVU_ENV_GROUPS[scope];
  return readEnv({ schema, env }) as TovuBootConfig<S>;
}

/** Every declared name, per scope — the inventory the env-read check compares source reads against. */
export function declaredTovuEnvNames(_required = {}, _optional = {}): Readonly<Record<TovuBootScope, readonly string[]>> {
  return {
    website: Object.keys(TOVU_ENV_GROUPS.website.vars),
    desktop: Object.keys(TOVU_ENV_GROUPS.desktop.vars),
    daemon: Object.keys(TOVU_ENV_GROUPS.daemon.vars),
  };
}
