/**
 * @file Behaviour tests for `site-transport-wiring.ts`: which open site the theme-preview streams and
 * the site-tool gateway resolve, and that both fetch through that site's own partition session. The
 * fetch binding and partition naming are the real modules; the subscription owner, the stream and
 * the gateway are captured so their ports can be driven directly.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as themePreview from "../../site-theme-preview.ts";
import { sitePartition } from "../../desktop-auth.ts";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";

type ThemePorts = Parameters<typeof themePreview.createSiteThemePreviewSubscriptions>[0];
type StreamArgs = Parameters<typeof themePreview.openSiteThemePreviewStream>[0];
let themeArgs: ThemePorts | undefined;
let gatewayArgs: { resolveSite: (input: { siteDir: string }) => unknown; request: (input: { target: { origin: string; generation: unknown }; path: string; init?: RequestInit }) => Promise<Response> } | undefined;
const streams: StreamArgs[] = [];

// The wiring module also binds the embedded chat to Electron, which plain node cannot import by name.
mock.module("electron", { namedExports: { app: {}, dialog: {}, ipcMain: {}, shell: {} } });
mock.module(new URL("../../site-theme-preview.ts", import.meta.url).href, { namedExports: {
  ...themePreview,
  createSiteThemePreviewSubscriptions: (args: ThemePorts) => { themeArgs = args; return { sync: () => undefined, stop: () => {}, watch: () => () => {} }; },
  openSiteThemePreviewStream: (args: StreamArgs) => { streams.push(args); return { close: () => {} }; },
} });
mock.module(new URL("../../desktop-site-tool-gateway.ts", import.meta.url).href, { namedExports: {
  createDesktopSiteToolGateway: (args: NonNullable<typeof gatewayArgs>) => { gatewayArgs = args; return { gateway: true }; },
} });

const { createSiteTransports } = await import("./site-transport-wiring.ts");

const fetched: { partition: string; url: string; init?: RequestInit }[] = [];
const operations: { name: string; outcome?: string }[] = [];
const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const server = (port: number) => ({ port, workspaceId: `ws-${port}`, adminUrl: `http://127.0.0.1:${port}/admin/`, onExit: () => {} }) as unknown as OpenSite["server"];
openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: server(4100) });

const reporter = { record: () => undefined } as never;
const { siteThemePreviews, desktopSiteTools, readSitePermissions } = createSiteTransports({
  openSites, desktopReporter: reporter,
  siteSession: ({ partition }) => ({ fetch: async (url, init) => { fetched.push({ partition, url, init }); return new Response("ok"); } }),
  desktopOperations: { trackOperation: ({ name }) => {
    const row: { name: string; outcome?: string } = { name };
    operations.push(row);
    return { run: (fn: () => unknown) => fn(), end: ({ outcome }: { outcome: string }) => { row.outcome = outcome; } } as never;
  } },
});
const theme = () => themeArgs ?? assert.fail("theme previews were not created");
const gateway = () => gatewayArgs ?? assert.fail("the site-tool gateway was not created");

test("both transports are the ones the wiring returns, and previews report to the launch's incident owner", () => {
  assert.equal(typeof siteThemePreviews.sync, "function");
  assert.deepEqual(desktopSiteTools, { gateway: true });
  assert.equal(theme().reporter, reporter);
});

test("a preview stream targets the open site's live server and partition; a closed site has no target", () => {
  const entry = openSites.get("/sites/bakery");
  assert.deepEqual(theme().ports.current({ siteDir: "/sites/bakery" }, {}), {
    port: 4100, workspaceId: "ws-4100", partition: sitePartition({ siteDir: "/sites/bakery" }), lifecycle: entry?.server,
  });
  assert.equal(theme().ports.current({ siteDir: "/sites/closed" }, {}), undefined);
});

test("a preview stream fetches through the target's partition session with credentials, tracked as a preview fetch", async () => {
  const target = { partition: "persist:site-a", port: 4100, workspaceId: "ws-4100" } as never;
  const onFrame = () => {};
  const getRevision = () => "r1";
  theme().ports.open({ target, getRevision, onFrame } as never, {});
  const stream = streams.at(-1) ?? assert.fail("no stream opened");
  assert.equal(stream.target, target);
  assert.equal(stream.onFrame, onFrame);
  assert.equal(stream.getRevision, getRevision);
  assert.equal(stream.reporter, reporter);
  await stream.fetch(new URL("http://127.0.0.1:4100/preview"), { method: "GET" } as never);
  assert.deepEqual(fetched.at(-1), { partition: "persist:site-a", url: "http://127.0.0.1:4100/preview", init: { method: "GET", credentials: "include" } });
  assert.deepEqual(operations.at(-1), { name: "desktop.site-preview.fetch", outcome: "completed" });
});

test("the gateway resolves a site to its admin origin, workspace and server lease; a closed site resolves to nothing", () => {
  const entry = openSites.get("/sites/bakery");
  assert.deepEqual(gateway().resolveSite({ siteDir: "/sites/bakery" }), { origin: "http://127.0.0.1:4100", workspaceId: "ws-4100", generation: entry?.server });
  assert.equal(gateway().resolveSite({ siteDir: "/sites/closed" }), undefined);
});

test("a tool request goes to the site that still holds the lease, through its partition, tracked as a site-tools fetch", async () => {
  const lease = openSites.get("/sites/bakery")?.server;
  await gateway().request({ target: { origin: "http://127.0.0.1:4100", generation: lease }, path: "/api/tools/list", init: { method: "POST" } });
  assert.deepEqual(fetched.at(-1), { partition: sitePartition({ siteDir: "/sites/bakery" }), url: "http://127.0.0.1:4100/api/tools/list", init: { method: "POST" } });
  assert.deepEqual(operations.at(-1), { name: "desktop.site-tools.fetch", outcome: "completed" });
});

test("a tool request for a lease the site no longer holds is refused, even when the port is reused", () => {
  const stale = openSites.get("/sites/bakery")?.server;
  openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: server(4100) });
  const before = fetched.length;
  assert.throws(() => gateway().request({ target: { origin: "http://127.0.0.1:4100", generation: stale }, path: "/api/tools/list" }), { message: "Site stopped or restarted" });
  assert.equal(fetched.length, before);
});

test("saved permissions are read from the on-screen site through its own partition", async () => {
  const before = fetched.length;
  // This fixture's site answers plain text, which is not a permissions snapshot.
  assert.equal(await readSitePermissions({ addressee: { siteDir: "/sites/bakery", name: "Bakery" } }), false);
  assert.equal(fetched[before]?.partition, sitePartition({ siteDir: "/sites/bakery" }));
  assert.equal(fetched[before]?.url, "http://127.0.0.1:4100/api/admin/v1/workspaces/ws-4100/system/assistant-full-cli");
});
