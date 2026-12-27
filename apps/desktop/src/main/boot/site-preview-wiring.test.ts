/**
 * @file Behaviour tests for `site-preview-wiring.ts`: which open site a sites-home guest previews,
 * which guests may be captured, and how the debounced scheduler and the capture are bound to the
 * profile. The target resolver and the guest admission rule are the real modules; the guest
 * registry, the capture, the scheduler and the preview store are captured so their ports can be driven.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as desktopHost from "@jini-ai/desktop-host";
import * as previewGuests from "./site-preview-guests.ts";
import * as sitePreview from "./site-preview.ts";
import { sitePartition } from "../../desktop-auth.ts";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";

type GuestArgs = Parameters<typeof previewGuests.createLivePreviewGuests>[0];
type CaptureArgs = Parameters<typeof sitePreview.createSitePreviewCapture>[0];
type SchedulerArgs = { ports: { current: (input: { key: string }) => unknown; capture: unknown;
  schedule: (input: { work: () => void; delayMs: number }) => ReturnType<typeof setTimeout>; cancel: (input: { timer: ReturnType<typeof setTimeout> }) => void } };
let guestArgs: GuestArgs | undefined;
let captureArgs: CaptureArgs | undefined;
let schedulerArgs: { args: SchedulerArgs; options: { debounceMs: number } } | undefined;
const scheduled: { method: string; key: string }[] = [];
const written: unknown[] = [];
const liveGuestCalls: unknown[] = [];
const capture = async () => true;

mock.module("electron", { namedExports: { app: { getPath: (name: string) => `/profile/${name}` } } });
mock.module("@jini-ai/desktop-host", { namedExports: {
  ...desktopHost,
  createPreviewScheduler: (args: SchedulerArgs, options: { debounceMs: number }) => {
    schedulerArgs = { args, options };
    return { schedule: ({ key }: { key: string }) => scheduled.push({ method: "schedule", key }), cancel: ({ key }: { key: string }) => scheduled.push({ method: "cancel", key }) };
  },
} });
mock.module(new URL("./site-preview-guests.ts", import.meta.url).href, { namedExports: {
  ...previewGuests,
  createLivePreviewGuests: (args: GuestArgs) => { guestArgs = args; return { liveGuest: (input: unknown) => { liveGuestCalls.push(input); return undefined; }, register: () => {} }; },
} });
mock.module(new URL("./site-preview.ts", import.meta.url).href, { namedExports: {
  ...sitePreview,
  createSitePreviewCapture: (args: CaptureArgs) => { captureArgs = args; return capture; },
} });
mock.module(new URL("../../site-preview-store.ts", import.meta.url).href, { namedExports: {
  writePreview: (input: unknown) => { written.push(input); },
} });

const { createSitePreviews } = await import("./site-preview-wiring.ts");

const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const server = (port: number) => ({ port, origin: `http://127.0.0.1:${port}`, onExit: () => {} }) as unknown as OpenSite["server"];
openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: server(4100) });
openSites.set("/sites/florist", { siteDir: "/sites/florist", server: server(4200) });
const sessions = new Map<string, object>();
const sessionFor = (partition: string) => { if (!sessions.has(partition)) sessions.set(partition, { partition }); return sessions.get(partition)!; };
const shellUrl = "file:///app/renderer/index.html";
const { livePreviewGuests, sitePreviewScheduler } = createSitePreviews({ openSites, shellUrl,
  desktopPartitions: { siteSession: ({ partition }) => sessionFor(partition) as never } });
const guests = () => guestArgs ?? assert.fail("live preview guests were not created");
const captures = () => captureArgs ?? assert.fail("the capture was not created");
const scheduler = () => schedulerArgs ?? assert.fail("the scheduler was not created");

test("a guest url resolves to the open site serving its origin, with that site's port and partition", () => {
  assert.ok(livePreviewGuests && sitePreviewScheduler);
  assert.deepEqual(guests().resolve({ url: "http://127.0.0.1:4200/admin/pages?x=1" }),
    { siteDir: "/sites/florist", port: 4200, partition: sitePartition({ siteDir: "/sites/florist" }) });
  assert.equal(guests().resolve({ url: "http://127.0.0.1:4999/" }), undefined, "no open site serves that origin");
  assert.equal(guests().resolve({ url: "not a url" }), undefined, "an unparsable guest url resolves to nothing");
});

test("only a guest hosted by the sites home page, in the site's own partition session, may be captured", () => {
  const target = { siteDir: "/sites/bakery", port: 4100, partition: sitePartition({ siteDir: "/sites/bakery" }) };
  const ownerContents = { getURL: () => shellUrl };
  const owner = { isDestroyed: () => false, webContents: ownerContents };
  const guest = { hostWebContents: ownerContents, session: sessionFor(target.partition) };
  assert.equal(guests().allowed({ owner, guest, target } as never), true);
  assert.equal(guests().allowed({ owner, guest: { ...guest, session: sessionFor("persist:other") }, target } as never), false);
  assert.equal(guests().allowed({ owner: { ...owner, webContents: { getURL: () => "http://evil.example/" } }, guest, target } as never), false);
});

test("a guest's schedule and cancel reach the debounced scheduler keyed by its site", () => {
  guests().schedule({ siteDir: "/sites/bakery" });
  guests().cancel({ siteDir: "/sites/florist" });
  assert.deepEqual(scheduled.slice(-2), [{ method: "schedule", key: "/sites/bakery" }, { method: "cancel", key: "/sites/florist" }]);
});

test("the capture reads the live guest, writes the png into this profile's preview store and warns to the log", (t) => {
  captures().ports.liveGuest({ siteDir: "/sites/bakery" });
  assert.deepEqual(liveGuestCalls.at(-1), { siteDir: "/sites/bakery" });
  const png = Buffer.from("png");
  captures().ports.writePreview({ siteDir: "/sites/bakery", png });
  assert.deepEqual(written.at(-1), { userDataDir: "/profile/userData", siteDir: "/sites/bakery", bytes: png });
  const warn = t.mock.method(console, "warn", () => {});
  captures().ports.warn({ message: "capture failed" });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["capture failed"]]);
});

test("the scheduler debounces captures, and its current target is the open site's, or none once it closed", () => {
  assert.equal(scheduler().options.debounceMs, sitePreview.PREVIEW_CAPTURE_DEBOUNCE_MS);
  assert.equal(scheduler().args.ports.capture, capture);
  assert.deepEqual(scheduler().args.ports.current({ key: "/sites/bakery" }),
    { siteDir: "/sites/bakery", port: 4100, partition: sitePartition({ siteDir: "/sites/bakery" }) });
  assert.equal(scheduler().args.ports.current({ key: "/sites/closed" }), undefined);
});

test("the scheduler's timers are real timeouts: scheduled work runs after its delay, and a cancelled one never runs", async () => {
  let ran = 0;
  scheduler().args.ports.schedule({ work: () => { ran += 1; }, delayMs: 1 });
  const cancelled = scheduler().args.ports.schedule({ work: () => { ran += 10; }, delayMs: 1 });
  scheduler().args.ports.cancel({ timer: cancelled });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ran, 1);
});
