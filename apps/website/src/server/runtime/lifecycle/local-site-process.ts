import { createProcessControlPort, nodeCommandShell } from "@jini-ai/node-adapters/process";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { formatErrorForLog } from "@jini-ai/core";
import { listSites, runningSiteUrl } from "#src/platform/site-dir/index";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { format } from "node:util";
/** Host adapter: Jini owns native process lifecycle; Tovu owns site boot and credential isolation. */
import path from "node:path";
import { mkdtempSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import { redactTovuLocalText } from "@tovu/contracts/diagnostics-redaction";
import { type probeLoopbackHttp, requestLoopbackHttp } from "@jini-ai/platform/net";
import { localSiteOrigin } from "../boot/site-listener-origin.js";
import { probeLocalSite } from "./local-site-probe.js";
import { allocatePort } from "@jini-ai/sidecar";
import { createNodeDaemonProcessAdapter, type NodeDaemonProcessOptions } from "@jini-ai/sidecar/supervisor/node";
import { listProcessSnapshots, readFlagValue, stopProcesses, waitForProcessExit } from "@jini-ai/platform/process";
import { omitEnvironmentKeys } from "@jini-ai/core/contracts/runtime";
import type { SpawnedDaemonProcess } from "@jini-ai/sidecar/supervisor";
import type { LocalSiteProcessPort, LocalSiteProcess } from "#src/platform/site-dir/index";
import { LocalSiteError, assertLocalSiteName } from "#src/platform/site-dir/index";
import { readSiteDir } from "#src/platform/site-dir/read-site-dir";
import { resolveCheckoutRoot } from "#src/platform/site-dir/product-root";
import { resolveDevTls, resolveDevTlsCertPaths } from "../../../platform/dev-host/dev-tls.js";
import { resolveLocalOwnerSignIn } from "../boot/local-owner-signin.js";
import { createServerLogBuffer } from "#src/platform/server-logs/log-buffer";
import { createServerLogFileSink } from "#src/platform/server-logs/log-file";
import { redactSecretShapes, TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { readPreviousAssistantDaemon } from "./assistant-daemon-registry.js";
import { waitForLocalAdminBuild } from "#src/platform/site-dir/index";

/** Platform's process functions behind core's port (node-adapters takes them injected). */
const nodeProcessControl = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });

/** Bind site-child diagnostics to a separate parent-owned file; the child owns server.log.
 * Reuses the existing redactor, bounded buffer and synchronous rotating sink. Native fatal errors
 * bypass console capture, so retain stderr until exit/pipe close, including split writes.
 * @returns A stderr sink, lifecycle observer and breadcrumb writer; no process policy changes.
 * @complexity O(chunk bytes) per write, at most the latest 65536 raw characters retained; redact before
 * taking the 4096-character diagnostic tail so a sliced vendor-token prefix cannot leak its suffix.
 */
export function localSiteProcessLog({ name, siteDir }: { name: string; siteDir: string }, _options = {}) {
  const redact = ({ text }: { text: string }) => redactTovuLocalText({ text: redactSecretShapes({ text }).text });
  const buffer = createServerLogBuffer({ redact });
  const sink = createServerLogFileSink({ filePath: path.join(siteDir, "ops/logs/local-site.log") });
  let stderrText = "";
  // A rolling window, never a latch: a native crash's tail comes last, after any verbose startup.
  const retain = ({ text }: { text: string }, _optional = {}) => { stderrText = (stderrText + text).slice(-65_536); };
  const decoder = new StringDecoder("utf8");
  const record = ({ message, level = "info", includeStderr = false }: { message: string; level?: "info" | "error"; includeStderr?: boolean }, _optional = {}) => {
    const tail = includeStderr ? `; stderr tail=${redact({ text: stderrText }).slice(-4096)}` : "";
    const entry = buffer.append({ level, source: "server", message: `[local-site ${name}] ${message}${tail}` });
    sink.write({ entry });
    // A full/unwritable site disk must still leave evidence in the serving host's log.
    if (!sink.isHealthy()) console.error(entry.message);
  };
  const stderr = new Writable({
    write(chunk, _encoding, done) {
      retain({ text: decoder.write(chunk) });
      done();
    },
    final(done) {
      retain({ text: decoder.end() });
      record({ message: "stderr closed", includeStderr: true }); done();
    },
  });
  return { stderr, record, observe({ child }: { child: SpawnedDaemonProcess }, _optional = {}) {
    record({ message: `spawned pid=${child.pid ?? "none"}` });
    child.on({ event: "exit", listener: ({ code, signal }) => {
      record({ level: code === 0 ? "info" : "error", includeStderr: true, message: `pid=${child.pid ?? "none"} exited code=${code ?? "none"} signal=${signal ?? "none"}` });
    } });
    child.on({ event: "error", listener: ({ error }) => {
      record({ level: "error", includeStderr: true, message: `pid=${child.pid ?? "none"} process error=${format(error)}` });
    } });
  } };
}

/** Paths and local capabilities for one dev pool, never provider/deploy secrets. The original
 * host is the only process owner; children relay management to it. @complexity O(1), fixed keys.
 */
function warmSiteEnvironment({ parent }: { parent: NodeJS.ProcessEnv }, _options = {}): NodeJS.ProcessEnv {
  if (parent.TOVU_DEV_WARM_SITES !== "1") return {};
  const keys = ["TOVU_DEV_WARM_SITES", "TOVU_DEV_WARM_CONTROL_URL", "TOVU_DEV_WARM_CONTROL_WORKSPACE",
    "TOVU_DEV_WARM_HOST_URL", "TOVU_DEV_WARM_CONTROL_TOKEN", "TOVU_SITES_HOME", "TOVU_SITE_ROOTS", "TOVU_DESKTOP_USER_DATA_DIR",
    "TOVU_BUNDLED_AGENT_PLUGINS_DIR", "NODE_EXTRA_CA_CERTS", "ELECTRON_RUN_AS_NODE"];
  return { ...Object.fromEntries(keys.filter(key => parent[key] !== undefined).map(key => [key, parent[key]])),
    TOVU_ENABLE_SITE_SWITCHER: "1", TOVU_SITE_SELECTION_PINNED: "1" };
}

/** Keep tsx's existing debounced dependency watcher around source children. Packaged children
 * keep their compiled entry. The watcher's CLI path comes from the dev launcher
 * (`development/scripts/dev.mjs` sets TOVU_DEV_TSX_CLI): tsx is a devDependency, and resolving it
 * here put it in the shipped server's import graph, which the desktop packaging guard refuses
 * (desktop 0.1.27). Without the path a source child runs once under `--import tsx`.
 * @complexity O(1), no process starts in this decision.
 */
function localSiteLaunchArgs({ compiled, watch, repoRoot, tsxCli }: { compiled: boolean; watch: boolean; repoRoot: string; tsxCli: string | undefined }, _options = {}): string[] {
  if (compiled) return [fileURLToPath(new URL("../../../platform/site-dir/local-site-child.js", import.meta.url))];
  const entry = path.join(repoRoot, "apps/website/src/platform/site-dir/local-site-child.ts");
  if (!watch || !tsxCli) return ["--import", "tsx", entry];
  return [tsxCli, "watch", "--clear-screen=false", "--exclude", "**/plugins-runtime/**", entry];
}

/** Allowlist OS necessities, then supply site-scoped values. Never inherit deploy/provider secrets.
 * HOME permits the site's own key resolver and local CLI authentication; no shell env file is loaded.
 * Warn when dropping installed-store overrides; bundled product sources are not installed state.
 * @complexity O(n) time/space for the isolated parent copy; the OS allowlist is fixed.
 */
export function localSiteChildEnv(
  { parent, siteDir, name, port, daemonPort, repoRoot, buildRoot }: { parent: NodeJS.ProcessEnv; siteDir: string; name: string; port: number; daemonPort: number; repoRoot: string; buildRoot: string },
  { pathExists, warn = console.warn }: { pathExists?: (path: string) => boolean; warn?: (message: string) => void } = {},
): NodeJS.ProcessEnv {
  const isolated = omitEnvironmentKeys({ env: parent,
    keys: ["TOVU_PLUGINS_DIR", "TOVU_SKILLS_DIR", "TOVU_AGENT_PLUGINS_DIR"],
  }, { caseInsensitive: process.platform === "win32" });
  if (isolated.omitted.length) {
    warn(`tovu local sites: dropped inherited ${isolated.omitted.join(", ")}; spawned sites use their own plugin and skill folders. Set overrides only for a direct single-site run.`);
  }
  const env: NodeJS.ProcessEnv = {};
  const windows = process.platform === "win32";
  const allowed = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "LC_ALL"]
    .map(key => windows ? key.toUpperCase() : key));
  // Windows names are case-insensitive; retain the parent's spelling without broadening the policy.
  for (const [key, value] of Object.entries(isolated.env)) {
    if (value !== undefined && allowed.has(windows ? key.toUpperCase() : key)) env[key] = value;
  }
  return { ...env, NODE_ENV: "development", PORT: String(port), TOVU_HOST: "127.0.0.1",
    TOVU_SITE: name, TOVU_SITE_DIR: siteDir, TOVU_AGENT_CWD: siteDir,
    TOVU_REPO_ROOT: repoRoot, TOVU_LOCAL_ADMIN_BUILD_ROOT: buildRoot, TOVU_LOCAL_SITE_OWNER_PID: String(process.pid),
    TOVU_ENABLE_SITE_SWITCHER: "0", ...warmSiteEnvironment({ parent }),
    // Carry a proven local capability, never a raw flag from a deployed/misconfigured parent.
    TOVU_DEV_OWNER_SIGNIN: resolveLocalOwnerSignIn({ env: parent }, { pathExists }).enabled ? "1" : "0",
    TOVU_API_URL: `http://127.0.0.1:${port}`, JINI_AGENT_DAEMON_PORT: String(daemonPort),
    JINI_AGENT_DAEMON_URL: `http://127.0.0.1:${daemonPort}`,
    ...(parent.TOVU_DISABLE_DEV_TLS === undefined ? {} : { TOVU_DISABLE_DEV_TLS: parent.TOVU_DISABLE_DEV_TLS }),
  };
}

/** Bind native effects without starting any child. @complexity O(1) assembly; tree-stop O(processes). */
export function createLocalSiteProcessPort(
  { switcherBase }: { switcherBase: string },
  { env = process.env, processOptions, probeHttp = probeLocalSite }: {
    env?: NodeJS.ProcessEnv; processOptions?: NodeDaemonProcessOptions; probeHttp?: typeof probeLoopbackHttp;
  } = {},
): LocalSiteProcessPort {
  const repoRoot = resolveCheckoutRoot({});
  const tls = resolveDevTls(resolveDevTlsCertPaths({ repoRoot }), { env });
  const scheme = tls.active ? "https" : "http";
  let buildRoot: string | undefined;
  const registry = { readLive: async () => null, write: async () => {}, removeIfCurrent: async () => {} };
  function existing({ name }: { name: string }) {
    const site = listSites({ cwd: switcherBase, env }).find((entry) => entry.name === name);
    return site ? stateForSite(site) : null;
  }
  return {
    existing,
    listExisting: () => listSites({ cwd: switcherBase, env }).flatMap((site) => { const state = stateForSite(site); return state ? [state] : []; }),
    isPortFree,
    async dispose() { if (buildRoot) await rm(buildRoot, { recursive: true, force: true }); },
    schedule({ run, delayMs }) { const timer = setTimeout(run, delayMs); timer.unref(); return () => clearTimeout(timer); },
    launch: createLocalSiteLauncher({ switcherBase, env, repoRoot, tls, scheme, registry, processOptions, probeHttp },
      () => buildRoot ??= mkdtempSync(path.join(os.tmpdir(), `tovu-local-sites-${process.pid}-`))),
  };
}

/** The live process is this site's daemon only when it names the daemon entry and the API pid that launched it. */
function isDaemonOwnedBy(
  { live, apiPid }: { live: Awaited<ReturnType<typeof listProcessSnapshots>>[number] | undefined; apiPid: number | undefined },
  _optional = {},
): boolean {
  const owner = live ? readFlagValue({ args: live.command.trim().split(/\s+/), flagName: "--local-site-api-pid" }) : null;
  return Boolean(live?.command.includes("agent-daemon-server")) && owner === String(apiPid);
}

interface LocalSiteLaunchContext {
  switcherBase: string; env: NodeJS.ProcessEnv; repoRoot: string;
  tls: ReturnType<typeof resolveDevTls>; scheme: string;
  registry: { readLive: () => Promise<null>; write: () => Promise<void>; removeIfCurrent: () => Promise<void> };
  processOptions: NodeDaemonProcessOptions | undefined; probeHttp: typeof probeLoopbackHttp;
}

function stateForSite(site: ReturnType<typeof listSites>[number]) {
  const record = site.running;
  return record ? { name: site.name, status: record.port > 0 ? "running" as const : "starting" as const,
    pid: record.pid, port: record.port || null, daemonPort: null, adminUrl: runningSiteUrl({ record }), app: record.app, external: true } : null;
}

const isPortFree: LocalSiteProcessPort["isPortFree"] = async ({ port }) => {
  try { await allocatePort({}, { port, host: "127.0.0.1" }); } catch { return false; }
  try { await allocatePort({}, { port, host: "::1" }); }
  catch (error) {
    // Missing IPv6 says nothing about a port on our IPv4 listener; a collision still refuses.
    return /EADDRNOTAVAIL|EAFNOSUPPORT/.test(error instanceof Error ? error.message : "");
  }
  return true;
};

function createLocalSiteLauncher(context: LocalSiteLaunchContext, getBuildRoot: () => string): LocalSiteProcessPort["launch"] {
  return async function launch({ name, port, daemonPort }): Promise<LocalSiteProcess> {
    const prepared = prepareLocalSiteChild(context, { name, port, daemonPort }, getBuildRoot);
    const { repoRoot, registry, processOptions } = context;
    const { args, childEnv, siteDir } = prepared;
    const diagnostics = localSiteProcessLog({ name, siteDir });
    const adapter = createNodeDaemonProcessAdapter({ command: process.execPath,
      args, cwd: repoRoot, env: childEnv, registry, process: nodeProcessControl, commandShell: nodeCommandShell({ env: process.env }) },
      { ...processOptions, stderr: diagnostics.stderr });
    const child = adapter.spawnDaemonProcess();
    diagnostics.observe({ child });
    if (child.pid === undefined) throw new LocalSiteError({ code: "SITE_START_FAILED" });
    return observeLocalSiteChild(context, { ...prepared, name, port, daemonPort, child, adapter, diagnostics });
  };
}

function prepareLocalSiteChild(context: LocalSiteLaunchContext, { name, port, daemonPort }: Parameters<LocalSiteProcessPort["launch"]>[0], getBuildRoot: () => string) {
  const { switcherBase, env, repoRoot, scheme } = context;
  assertLocalSiteName({ name });
  const site = listSites({ cwd: switcherBase, env }).find((entry) => entry.name === name);
  if (!site) throw new LocalSiteError({ code: "SITE_NOT_FOUND" });
  const siteDir = site.dir;
  // Realpath containment is checked by the directory owner before either boot or Trash.
  // The validated registry owns arbitrary adopted paths; Trash separately requires containment.
  readSiteDir({ dir: siteDir });
  // Encode ownership atomically with creation so a restart can reclaim only dead hosts' builds.
  const childBuildRoot = getBuildRoot();
  const childEnv = localSiteChildEnv({ parent: env, name, siteDir, port, daemonPort, repoRoot, buildRoot: childBuildRoot });
  const retireToken = randomBytes(32).toString("hex");
  childEnv.TOVU_DEV_RETIRE_TOKEN = retireToken;
  childEnv.TOVU_API_URL = localSiteOrigin({ scheme, port });
  // Match packaged journeys: a supplied production admin bundle can be shared without rebuilding.
  if (env.TOVU_ADMIN_DIST) childEnv.TOVU_ADMIN_DIST = env.TOVU_ADMIN_DIST;
  const compiled = import.meta.filename.endsWith(".js");
  const watch = !compiled && env.TOVU_DEV_WARM_SITES === "1";
  if (watch) childEnv.TOVU_LOCAL_SITE_WATCH = "1";
  const args = localSiteLaunchArgs({ compiled, watch, repoRoot, tsxCli: env.TOVU_DEV_TSX_CLI });
  return { siteDir, childBuildRoot, childEnv, retireToken, watch, args };
}

function createLocalDaemonDiscovery(context: LocalSiteLaunchContext, { name, daemonPort, siteDir, child, watch }: {
  name: string; daemonPort: number; siteDir: string; child: SpawnedDaemonProcess; watch: boolean;
}) {
  const { switcherBase, env } = context;
  let daemon: SpawnedDaemonProcess | undefined;
  async function discoverDaemon() {
    // Inspect this site explicitly; the serving host may have a different TOVU_SITE_DIR.
    const record = await readPreviousAssistantDaemon({ siteDir }, { env: {} });
    const pid = record?.port === daemonPort ? record.pid : daemon?.pid;
    if (pid === undefined) return;
    const live = (await listProcessSnapshots()).find((item) => item.pid === pid);
    const apiPid = watch ? listSites({ cwd: switcherBase, env }).find(site => site.name === name)?.running?.pid : child.pid;
    if (!isDaemonOwnedBy({ live, apiPid })) { daemon = undefined; return; }
    daemon = { pid, on() {}, kill(_required, { signal = "SIGTERM" } = {}) {
      try { process.kill(pid, signal); return true; } catch { return false; }
    } };
  }
  return { discoverDaemon, get daemon() { return daemon; } };
}

function observeLocalSiteChild(context: LocalSiteLaunchContext, prepared: ReturnType<typeof prepareLocalSiteChild> & {
  name: string; port: number; daemonPort: number; child: SpawnedDaemonProcess;
  adapter: ReturnType<typeof createNodeDaemonProcessAdapter>; diagnostics: ReturnType<typeof localSiteProcessLog>;
}): LocalSiteProcess {
  const { scheme, tls } = context;
  const { name, port, daemonPort, siteDir, child, adapter, diagnostics, watch, childEnv, childBuildRoot, retireToken } = prepared;
  let exited = false;
  const listeners = new Set<() => void>();
  child.on({ event: "exit", listener: () => { exited = true; for (const listener of listeners) listener(); } });
  child.on({ event: "error", listener: () => { exited = true; for (const listener of listeners) listener(); } });
  const discovery = createLocalDaemonDiscovery(context, { name, daemonPort, siteDir, child, watch });
  const { discoverDaemon } = discovery;
  const retirementRequest = ({ method }: { method: string }, _optional = {}) => requestLoopbackHttp({ url: `${localSiteOrigin({ scheme, port })}/internal/dev-site-retire`,
    method, headers: { "x-tovu-retire": retireToken } }, { certificate: tls.credentials?.cert });
  return {
    pid: child.pid!,
    ...createLocalSiteRetirement({ retirementRequest, diagnostics }),
    onExit({ listener }) { listeners.add(listener); if (exited) listener(); },
    ready: createLocalSiteReadiness(context, { child, childEnv, childBuildRoot, diagnostics, port }, { exited: () => exited, discoverDaemon }),
    async terminate() {
      diagnostics.record({ message: `pid=${child.pid} supervisor requested tree termination` });
      try { await discoverDaemon(); } catch { /* Tree teardown must still run when discovery fails. */ }
      // A daemon detaches into its own group. Keep its identity even after API crash/reparenting.
      await adapter.terminateProcess({ child });
      await discoverDaemon();
      if (discovery.daemon) await adapter.terminateProcess({ child: discovery.daemon });
    },
    killNow() {
      diagnostics.record({ message: `pid=${child.pid} host shutdown requested tree termination` });
      void adapter.terminateProcess({ child }).catch((error: unknown) => diagnostics.record({ level: "error", message: `Could not terminate the site process: ${describeErrorForLog({ err: error })}` }));
      if (discovery.daemon) void adapter.terminateProcess({ child: discovery.daemon }).catch((error: unknown) => diagnostics.record({ level: "error", message: `Could not terminate the site daemon: ${describeErrorForLog({ err: error })}` }));
    },
  };
}

function createLocalSiteRetirement({ retirementRequest, diagnostics }: {
  retirementRequest: (input: { method: string }) => ReturnType<typeof requestLoopbackHttp>; diagnostics: ReturnType<typeof localSiteProcessLog>;
}, _optional = {}) {
  const cancel = ({ formatError }: { formatError: (required: { error: unknown }) => string }, _options = {}) =>
    retirementRequest({ method: "DELETE" }).then((response) => {
      if (response.status !== 204) diagnostics.record({ level: "error", message: `Could not cancel site retirement: HTTP ${response.status}` });
    }).catch((error: unknown) => diagnostics.record({ level: "error", message: `Could not cancel site retirement: ${formatError({ error })}` }));
  return {
    async tryRetire() {
      try { return (await retirementRequest({ method: "POST" })).status === 204; }
      catch {
        // Retirement is an optional probe; undo a partial request before refusing eviction.
        await cancel({ formatError: ({ error }) => describeErrorForLog({ err: error }) });
        return false;
      }
    },
    async cancelRetirement() { await cancel({ formatError: ({ error }) => formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS) }); },
  };
}

function createLocalSiteReadiness(context: LocalSiteLaunchContext, { child, childEnv, childBuildRoot, diagnostics, port }: {
  child: SpawnedDaemonProcess; childEnv: NodeJS.ProcessEnv; childBuildRoot: string; diagnostics: ReturnType<typeof localSiteProcessLog>; port: number;
}, state: { exited: () => boolean; discoverDaemon: () => Promise<void> }) {
  const { scheme, tls, probeHttp } = context;
  return async function ready() {
    if (!childEnv.TOVU_ADMIN_DIST) await waitForLocalAdminBuild({ runtimeDir: childBuildRoot, exited: state.exited });
    if (state.exited()) return false;
    try { await state.discoverDaemon(); }
    catch (error) {
      diagnostics.record({ level: "error", message: `pid=${child.pid} readiness discovery failed: ${format(error)}` });
      throw error;
    }
    if (state.exited()) return false;
    const probeOptions = { certificate: tls.credentials?.cert, servername: "localhost" };
    const apiReady = await probeHttp({ url: `${localSiteOrigin({ scheme, port })}/readyz` }, probeOptions);
    const adminReady = apiReady && await probeHttp({ url: `${localSiteOrigin({ scheme, port })}/admin/` }, probeOptions);
    if (!adminReady) diagnostics.record({ message: `pid=${child.pid} readiness failed: readyz=${apiReady}, admin=${apiReady ? adminReady : "not probed"}` });
    return adminReady;
  };
}
