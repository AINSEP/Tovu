/**
 * @file Behaviour tests for `site-serving-wiring.ts`: the desktop capability's site power and state
 * ports, the agent service's MCP connection, and each port the site backend reaches a site through.
 * Partition naming and the power refusal are the real modules; the local-access owner, the MCP
 * runtime, the agent service, the site backend and the session/registry effects are captured.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as desktopAuth from "../../desktop-auth.ts";
import * as sharedSitesModule from "../../shared-sites.ts";
import * as siteChildRegistryModule from "../../site-child-registry.ts";
import * as tovuServer from "../../tovu-server.ts";
import { SitePowerRefusal } from "../../desktop-ipc-failure.ts";
import { DESKTOP_MCP_TOKEN_ENV, DESKTOP_MCP_URL_ENV } from "../../sites-mcp-identity.ts";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";

type Fn = (...args: never[]) => unknown;
const calls: { what: string; input: unknown }[] = [];
const record = (what: string, answer?: unknown) => (input: unknown) => { calls.push({ what, input }); return answer; };
const last = (what: string) => calls.filter((call) => call.what === what).at(-1)?.input ?? assert.fail(`no ${what} call`);
const captured: { mcp?: { context: Record<string, Fn | unknown>; warn: Fn; options: Record<string, unknown> }; agent?: { input: Record<string, unknown>; ports: Record<string, Fn | unknown> }; backend?: Record<string, Fn | unknown> } = {};
const shown: string[] = [];
let mcpEnv: Record<string, string> = {};
const localAccess = { read: () => "off", adopt: async (input: unknown) => { calls.push({ what: "adopt", input }); } };
const desktopMcpHttp = {
  environment: async () => mcpEnv,
  connectSite: (input: unknown) => calls.push({ what: "connectSite", input }),
};
class FakeWindow { readonly options: unknown; constructor(options: unknown) { this.options = options; } }
const electron = {
  app: { getPath: (name: string) => `/profile/${name}`, isPackaged: true },
  BrowserWindow: FakeWindow, net: { net: true },
  shell: { showItemInFolder: (target: string) => shown.push(target) },
};

mock.module("electron", { namedExports: electron });
mock.module(new URL("../../local-access.ts", import.meta.url).href, { namedExports: { createDesktopLocalAccess: record("createDesktopLocalAccess", localAccess) } });
mock.module(new URL("../../desktop-mcp-http.ts", import.meta.url).href, { namedExports: {
  createDesktopMcpHttpRuntime: (args: { context: Record<string, unknown>; warn: Fn }, options: Record<string, unknown>) => {
    captured.mcp = { ...args, options };
    return desktopMcpHttp;
  },
} });
mock.module(new URL("../../desktop-agent-service.ts", import.meta.url).href, { namedExports: {
  createDesktopAgentService: (input: Record<string, unknown>, ports: Record<string, unknown>) => { captured.agent = { input, ports }; return { agent: true }; },
} });
mock.module(new URL("./site-backend.ts", import.meta.url).href, { namedExports: {
  createSiteBackend: ({ ports }: { ports: Record<string, unknown> }) => { captured.backend = ports; return { backend: true }; },
} });
mock.module(new URL("../../tovu-server.ts", import.meta.url).href, { namedExports: { ...tovuServer, startTovuServer: record("startTovuServer", { started: true }) } });
mock.module(new URL("../../desktop-capture.ts", import.meta.url).href, { namedExports: { startDesktopCaptureBridge: record("startDesktopCaptureBridge", { bridge: true }) } });
mock.module(new URL("../../admin-dev-proxy.ts", import.meta.url).href, { namedExports: { resolveAdminDevProxyUrl: record("resolveAdminDevProxyUrl", null) } });
mock.module(new URL("../../shared-sites.ts", import.meta.url).href, { namedExports: {
  ...sharedSitesModule, attachRunningSite: record("attachRunningSite", { attached: true }), rememberSharedSiteOpen: record("rememberSharedSiteOpen"),
} });
mock.module(new URL("../../site-child-registry.ts", import.meta.url).href, { namedExports: {
  ...siteChildRegistryModule, siteChildRegistry: { ...siteChildRegistryModule.siteChildRegistry, recordOpened: record("recordOpened") },
} });
mock.module(new URL("../../desktop-auth.ts", import.meta.url).href, { namedExports: {
  ...desktopAuth,
  armDesktopOwnerSignIn: record("armDesktopOwnerSignIn", { armed: true }),
  ensureSiteSession: record("ensureSiteSession", "ensured"),
  redeemBootSession: record("redeemBootSession", "redeemed"),
} });

const { createDesktopCapability, createDesktopSiteServing } = await import("./site-serving-wiring.ts");

/** One captured port by name, asserted to be a function, so a renamed or dropped port fails by name. */
const port = (ports: Record<string, unknown>, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...args: unknown[]) => unknown;
};

const sessions = (partition: string) => ({ partition });
type Lifecycle = ReturnType<NonNullable<Parameters<typeof createDesktopCapability>[0]["siteLifecycle"]>>;
let lifecycle: Lifecycle | undefined;
const desktopSiteUi = { siteRef: () => "ref", readScreen: () => "screen", openSiteTab: () => "tab" };
const beforeAddedRows = () => {};
const reporter = { record: () => undefined } as never;
const operations = { trackOperation: () => undefined } as never;
const preferenceChanged = () => {};
const capability = createDesktopCapability({
  desktopReporter: reporter, desktopOperations: operations, projectsPath: "/profile/projects.json", preferencePath: "/profile/prefs.json",
  preferenceChanged, desktopSiteUi: desktopSiteUi as never, siteLifecycle: () => lifecycle, desktopPartitions: { beforeAddedRows } as never,
});
const mcp = () => captured.mcp ?? assert.fail("the MCP runtime was not created");
const context = () => mcp().context as Record<string, unknown>;

test("the capability reads local access from this profile's preferences and exposes the desktop UI to MCP", () => {
  assert.deepEqual(last("createDesktopLocalAccess"), { preferencePath: "/profile/prefs.json" });
  assert.equal(capability.localAccess, localAccess);
  assert.equal(capability.desktopMcpHttp, desktopMcpHttp);
  assert.equal(mcp().options.readLocalAccess, localAccess.read);
  assert.equal(mcp().context.reporter, reporter);
  assert.equal(mcp().context.identityOperations, operations);
  assert.equal(mcp().context.projectsPath, "/profile/projects.json");
  assert.equal(mcp().context.preferencePath, "/profile/prefs.json");
  assert.equal(mcp().context.preferenceChanged, preferenceChanged);
  assert.equal(mcp().context.siteRef, desktopSiteUi.siteRef);
  assert.equal(mcp().context.readScreen, desktopSiteUi.readScreen);
  assert.equal(mcp().context.openSiteTab, desktopSiteUi.openSiteTab);
  assert.equal(mcp().context.beforeAddedRows, beforeAddedRows);
});

test("before Projects is open a site reads as stopped and power is refused with guidance", async () => {
  lifecycle = undefined;
  assert.equal(port(context(), "readSiteState")({ row: { siteDir: "/sites/bakery" } } as never), "stopped");
  assert.equal(port(context(), "powerReceipt")({ id: "r1" } as never), undefined);
  await assert.rejects(port(context(), "powerSite")({ action: "start" } as never) as Promise<unknown>,
    (error: unknown) => error instanceof SitePowerRefusal && error.guidance === "Open Projects before managing the site's power.");
});

test("once Projects is open, state, power and receipts go to the site lifecycle", async () => {
  const seen: unknown[] = [];
  lifecycle = {
    readSite: (input: unknown, options: unknown) => { seen.push(["readSite", input, options]); return { status: "running" }; },
    power: { act: async (input: unknown, options: unknown) => { seen.push(["act", input, options]); return { ok: true }; }, receipt: (input: unknown) => ({ receipt: input }) },
  } as unknown as Lifecycle;
  const row = { siteDir: "/sites/bakery" };
  assert.equal(port(context(), "readSiteState")({ row } as never), "running");
  assert.deepEqual(await port(context(), "powerSite")({ action: "stop" } as never, { force: true } as never), { ok: true });
  assert.deepEqual(await port(context(), "powerSite")({ action: "start" } as never), { ok: true });
  assert.deepEqual(port(context(), "powerReceipt")({ id: "r1" } as never), { receipt: { id: "r1" } });
  assert.deepEqual(seen, [["readSite", { id: "/sites/bakery" }, { row }], ["act", { action: "stop" }, { force: true }], ["act", { action: "start" }, {}]]);
});

test("revealing a path shows it in the OS file browser, and MCP warnings reach the log", async (t) => {
  await port(context(), "revealPath")({ target: "/sites/bakery/content" } as never);
  assert.deepEqual(shown, ["/sites/bakery/content"]);
  const warn = t.mock.method(console, "warn", () => {});
  mcp().warn({ message: "listener closed" } as never);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["listener closed"]]);
});

const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const mirrors: unknown[] = [];
const desktopLog = { mirror: (input: unknown) => { mirrors.push(input); return { mirrored: input }; } };
const desktopPartitions = { acquireSite: record("acquireSite", { acquired: true }), siteSession: ({ partition }: { partition: string }) => sessions(partition) };
const sharedSites = { workspace: true };
const capturePool = { pool: true };
const productState = { product: { launch: { launch: true } } };
const syncs: unknown[] = [];
const siteThemePreviews = { sync: (input: unknown, options: unknown) => { syncs.push([input, options]); return undefined; } };
const serving = createDesktopSiteServing({
  payloadRoot: "/payload", cliMode: "packaged" as never, desktopReporter: reporter, capability, desktopLog: desktopLog as never,
  desktopPartitions: desktopPartitions as never, sharedSites: sharedSites as never, capturePool: capturePool as never,
  productState: productState as never, localFailureRecords: true, baseToolchainEnv: { PATH: "/toolchain/bin" }, openSites, siteThemePreviews: siteThemePreviews as never,
});
const agent = () => captured.agent ?? assert.fail("the agent service was not created");
const backend = () => captured.backend ?? assert.fail("the site backend was not created");

test("the agent service runs the payload with this profile's registry, the local access owner and the daemon log mirror", () => {
  assert.deepEqual(serving.desktopAgentService, { agent: true });
  assert.deepEqual(serving.siteBackend, { backend: true });
  assert.equal(agent().input.repoRoot, "/payload");
  assert.equal(agent().input.cliMode, "packaged");
  assert.equal(agent().input.registryPath, siteChildRegistryModule.agentServiceRegistryPath({ registryDir: siteChildRegistryModule.registryDirPath({ userDataDir: "/profile/userData" }) }, {}));
  assert.equal(agent().ports.reporter, reporter);
  assert.equal(agent().ports.localAccess, localAccess);
  assert.deepEqual(agent().ports.mirrored, { source: "daemon" });
  assert.deepEqual(mirrors, [{ source: "daemon" }]);
  assert.equal(backend().agentService, serving.desktopAgentService);
});

test("the daemon's MCP connection is the listener's url and token, and is refused while either is missing", async () => {
  const connect = agent().ports.getMcpConnection as () => Promise<unknown>;
  mcpEnv = { [DESKTOP_MCP_URL_ENV]: "http://127.0.0.1:5000/mcp", [DESKTOP_MCP_TOKEN_ENV]: "token-1" };
  assert.deepEqual(await connect(), { url: "http://127.0.0.1:5000/mcp", token: "token-1" });
  mcpEnv = { [DESKTOP_MCP_URL_ENV]: "http://127.0.0.1:5000/mcp" };
  await assert.rejects(connect(), { message: "Desktop MCP is unavailable." });
  mcpEnv = { [DESKTOP_MCP_TOKEN_ENV]: "token-1" };
  await assert.rejects(connect(), { message: "Desktop MCP is unavailable." });
});

test("a site's partition, lease, attach and open memory go through its own dir and the shared workspace", () => {
  assert.equal(port(backend(), "partitionFor")({ siteDir: "/sites/bakery" } as never), desktopAuth.sitePartition({ siteDir: "/sites/bakery" }));
  assert.deepEqual(port(backend(), "acquirePartition")({ siteDir: "/sites/bakery" } as never), { acquired: true });
  assert.deepEqual(last("acquireSite"), { siteDir: "/sites/bakery" });
  assert.deepEqual(port(backend(), "attachRunning")({ siteDir: "/sites/bakery" } as never), { attached: true });
  assert.deepEqual(last("attachRunningSite"), { workspace: sharedSites, dir: "/sites/bakery" });
  port(backend(), "rememberOpen")({ siteDir: "/sites/bakery" } as never);
  assert.deepEqual(last("rememberSharedSiteOpen"), { workspace: sharedSites, dir: "/sites/bakery" });
  assert.equal(backend().openSites, openSites);
  assert.deepEqual(backend().baseToolchainEnv, { PATH: "/toolchain/bin" });
  assert.equal(typeof port(backend(), "now")(), "number");
});

test("a server starts from the payload with the site log mirror, the packaged flag and the product launch telemetry", () => {
  assert.deepEqual(port(backend(), "startServer")({ siteDir: "/sites/bakery", port: 4100 } as never), { started: true });
  assert.deepEqual(last("startTovuServer"), { siteDir: "/sites/bakery", port: 4100, mirror: { mirrored: { source: "site" } },
    isPackaged: true, localFailureRecords: true, productTelemetry: productState.product.launch, repoRoot: "/payload" });
  port(backend(), "resolveAdminDevProxyUrl")();
  assert.deepEqual(last("resolveAdminDevProxyUrl"), { isPackaged: true, env: process.env });
});

test("the capture bridge creates real app windows over the launch's capture pool", () => {
  port(backend(), "startCaptureBridge")();
  const input = last("startDesktopCaptureBridge") as { createWindow: (options: unknown) => FakeWindow; capturePool: unknown };
  assert.equal(input.capturePool, capturePool);
  const window = input.createWindow({ show: false });
  assert.ok(window instanceof FakeWindow);
  assert.deepEqual(window.options, { show: false });
});

test("the desktop MCP env and site connection come from the listener; a connected site's exit is observed on its server", async () => {
  mcpEnv = { [DESKTOP_MCP_URL_ENV]: "u" };
  assert.deepEqual(await port(backend(), "desktopMcpEnv")(), { [DESKTOP_MCP_URL_ENV]: "u" });
  const listeners: unknown[] = [];
  const server = { adminUrl: "http://127.0.0.1:4100/admin/", onExit: ({ listener }: { listener: unknown }) => listeners.push(listener) };
  port(backend(), "connectDesktopMcp")({ server } as never);
  const connected = last("connectSite") as { adminUrl: string; onExit: (input: { listener: unknown }) => void };
  assert.equal(connected.adminUrl, server.adminUrl);
  const listener = () => {};
  connected.onExit({ listener });
  assert.deepEqual(listeners, [listener]);
});

test("a site's open is recorded in the child registry and its theme preview is resynced", () => {
  port(backend(), "recordSiteOpened")({ registryPath: "/profile/registry", row: { siteDir: "/sites/bakery" } } as never);
  assert.deepEqual(last("recordOpened"), { registryDir: "/profile/registry", row: { siteDir: "/sites/bakery" } });
  port(backend(), "syncThemePreview")({ siteDir: "/sites/bakery" } as never);
  assert.deepEqual(syncs.at(-1), [{ siteDir: "/sites/bakery" }, {}]);
});

test("owner sign-in, the session check and the boot redeem all use the site's own partition session and Electron's net", () => {
  port(backend(), "armOwnerSignIn")({ partition: "persist:site-a", adminUrl: "http://a/", workspaceId: "ws" } as never);
  assert.deepEqual(last("armDesktopOwnerSignIn"), { session: { partition: "persist:site-a" }, adminUrl: "http://a/", workspaceId: "ws" });
  const redeem = async () => {};
  assert.equal(port(backend(), "ensureSession")({ partition: "persist:site-a", adminUrl: "http://a/", redeem } as never), "ensured");
  assert.deepEqual(last("ensureSiteSession"), { net: electron.net, session: { partition: "persist:site-a" }, adminUrl: "http://a/", redeem });
  assert.equal(port(backend(), "redeemBootSession")({ partition: "persist:site-a", adminUrl: "http://a/", bootToken: "boot" } as never), "redeemed");
  assert.deepEqual(last("redeemBootSession"), { net: electron.net, session: { partition: "persist:site-a" }, adminUrl: "http://a/", bootToken: "boot" });
});

test("local access adopts only a server that brought its own desktop control, provisioned in the site's partition", async () => {
  await assert.rejects(port(backend(), "adoptLocalAccess")({ partition: "persist:site-a", server: {} } as never) as Promise<unknown>, { message: "Missing owned Desktop control." });
  const provisioned: unknown[] = [];
  const control = { connected: () => true, applyLocalAccess: () => {}, provision: (session: unknown) => { provisioned.push(session); return "provisioned"; } };
  const server = { localControl: control, stop: async () => {}, onExit: () => {} };
  await port(backend(), "adoptLocalAccess")({ partition: "persist:site-a", server } as never);
  const adopted = last("adopt") as { server: Record<string, unknown>; provision: () => unknown };
  assert.deepEqual(adopted.server, { connected: control.connected, applyLocalAccess: control.applyLocalAccess, stop: server.stop, onExit: server.onExit });
  assert.equal(adopted.provision(), "provisioned");
  assert.deepEqual(provisioned, [{ partition: "persist:site-a" }]);
});

test("the backend's log, warn and error lines reach the matching console streams", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const error = t.mock.method(console, "error", () => {});
  port(backend(), "log")({ message: "started" } as never);
  port(backend(), "warn")({ message: "slow" } as never);
  port(backend(), "error")({ message: "failed" } as never);
  assert.deepEqual([log, warn, error].map((spy) => spy.mock.calls.map((call) => call.arguments)), [[["started"]], [["slow"]], [["failed"]]]);
});
