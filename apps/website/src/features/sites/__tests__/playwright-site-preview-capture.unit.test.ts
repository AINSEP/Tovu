import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import { createPlaywrightSitePreviewCapture, createSitePreviewCaptureForHost, encodeJpeg, type PreviewBrowser, type PreviewBrowserLauncher } from "../site-preview/playwright-site-preview-capture.js";
import { importPlaywrightChromium, playwrightModuleLoader } from "../../../platform/headless-browser/playwright-loader.js";

/**
 * @file `playwright-site-preview-capture.ts` — the headless capture adapter, against a structural
 * fake browser (no Chromium; injected launcher and real Sharp encoding).
 */

function fakeLauncher({ failAt, status = 200, png = Buffer.from("png") }: { failAt?: "launch" | "goto"; png?: Buffer; status?: number } = {}) {
  const calls: string[] = [];
  const browser: PreviewBrowser = {
    async newContext(options) {
      calls.push(`context:${options.viewport.width}x${options.viewport.height}:${options.ignoreHTTPSErrors}`);
      return {
        async newPage() {
          return {
            async goto(url, options) { calls.push(`goto:${url}:${options.waitUntil}:${options.timeout}`); if (failAt === "goto") throw new Error("net::ERR_CONNECTION_REFUSED"); return { status: () => status }; },
            async waitForTimeout(ms) { calls.push(`settle:${ms}`); },
            async screenshot(options) { calls.push(`shot:${options.type}`); return png; },
          };
        },
        async close() { calls.push("context-close"); },
      };
    },
    async close() { calls.push("browser-close"); },
  };
  const launcher: PreviewBrowserLauncher = {
    async launch(options) {
      calls.push(`launch:${options.headless}:${options.args.join(" ")}`);
      if (failAt === "launch") throw new Error("Executable doesn't exist");
      return browser;
    },
  };
  return { launcher, calls };
}

test("captures the public root at 1280x800 after a settle, resizes to 640, and reuses one browser until close", async () => {
  const { launcher, calls } = fakeLauncher();
  const resized: string[] = [];
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, {
    loadLauncher: async () => launcher,
    resize: async ({ png, width }) => { resized.push(`${png.toString()}@${width}`); return Buffer.from("jpeg"); },
    log: () => assert.fail("no failure expected"),
  });
  assert.equal((await port.capture({ url: "https://localhost:3101/" }))?.toString(), "jpeg");
  assert.equal((await port.capture({ url: "https://localhost:3102/" }))?.toString(), "jpeg");
  await port.close();
  await port.close();
  assert.deepEqual(resized, ["png@640", "png@640"]);
  assert.deepEqual(calls, [
    "launch:true:--no-sandbox --disable-dev-shm-usage",
    "context:1280x800:true", "goto:https://localhost:3101/:load:15000", "settle:1200", "shot:png", "context-close",
    "context:1280x800:true", "goto:https://localhost:3102/:load:15000", "settle:1200", "shot:png", "context-close",
    "browser-close",
  ]);
});

test("default Sharp resizing stores a 640px JPEG and releases the injected browser", async t => {
  const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "red" } }).png().toBuffer();
  const { launcher, calls } = fakeLauncher({ png });
  // Only the launcher is replaced; the JPEG encoder stays real. Host loading is checked separately below.
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { loadLauncher: async () => launcher });
  t.after(() => port.close());
  const jpeg = await port.capture({ url: "https://localhost:3101/" });
  assert.ok(jpeg);
  const metadata = await sharp(jpeg).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height], ["jpeg", 640, 400]);
  await port.close();
  assert.deepEqual(calls, [
    "launch:true:--no-sandbox --disable-dev-shm-usage",
    "context:1280x800:true", "goto:https://localhost:3101/:load:15000", "settle:1200", "shot:png", "context-close",
    "browser-close",
  ]);
});

test("default Chromium loading delegates to the host module loader", async t => {
  const chromium = { launch: async () => assert.fail("loading must not launch a browser") };
  const load = t.mock.method(playwrightModuleLoader, "load", async () => ({ chromium }));

  assert.equal(await importPlaywrightChromium(), chromium);
  assert.equal(load.mock.callCount(), 1);
  assert.deepEqual(load.mock.calls[0]?.arguments, [{ moduleName: "playwright" }]);
});

test("the default logger warns when a capture fails and returns a placeholder", async t => {
  const { launcher } = fakeLauncher({ failAt: "launch" });
  const warnings: string[] = [];
  t.mock.method(console, "warn", (message: string) => warnings.push(message));
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { loadLauncher: async () => launcher });
  t.after(() => port.close());
  assert.equal(await port.capture({ url: "http://localhost:3101/" }), null);
  assert.deepEqual(warnings, ["[site-preview] could not capture http://localhost:3101/: Executable doesn't exist"]);
});

test("a page that fails to load is a logged null, and its context is still closed", async () => {
  const { launcher, calls } = fakeLauncher({ failAt: "goto" });
  const logs: string[] = [];
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { loadLauncher: async () => launcher, resize: async () => Buffer.from("x"), log: (m) => logs.push(m) });
  assert.equal(await port.capture({ url: "http://localhost:3101/" }), null);
  assert.deepEqual(logs, ["[site-preview] could not capture http://localhost:3101/: net::ERR_CONNECTION_REFUSED"]);
  assert.equal(calls.at(-1), "context-close");
});

test("a missing browser is a null capture and close does not throw; the next drain launches again", async () => {
  const { launcher, calls } = fakeLauncher({ failAt: "launch" });
  const logs: string[] = [];
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { loadLauncher: async () => launcher, log: (m) => logs.push(m) });
  assert.equal(await port.capture({ url: "http://localhost:3101/" }), null);
  await port.close();
  assert.equal(await port.capture({ url: "http://localhost:3101/" }), null);
  assert.equal(calls.filter((call) => call.startsWith("launch:")).length, 2);
  assert.deepEqual(logs, [
    "[site-preview] could not capture http://localhost:3101/: Executable doesn't exist",
    "[site-preview] could not capture http://localhost:3101/: Executable doesn't exist",
  ]);
});

test("with no injected launcher the adapter launches Chromium from the host module loader with the loopback-only flags", async t => {
  const { launcher, calls } = fakeLauncher();
  const load = t.mock.method(playwrightModuleLoader, "load", async () => ({ chromium: launcher }));
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { resize: async ({ width }) => Buffer.from(`jpeg:${width}`), log: () => assert.fail("no failure expected") });

  assert.equal((await port.capture({ url: "https://localhost:3101/" }))?.toString(), "jpeg:640");
  await port.close();

  assert.equal(load.mock.callCount(), 1);
  assert.equal(calls[0], "launch:true:--no-sandbox --disable-dev-shm-usage");
  assert.equal(calls.at(-1), "browser-close");
});

test("default preview capture falls back to system Chrome with the same loopback flags", async t => {
  const { launcher, calls } = fakeLauncher();
  const launches: Array<{ headless?: boolean; args?: readonly string[]; channel?: string }> = [];
  t.mock.method(playwrightModuleLoader, "load", async () => ({ chromium: {
    async launch(options: { headless?: boolean; args?: readonly string[]; channel?: string } = {}) {
      launches.push(options);
      if (options.channel !== "chrome") throw new Error("downloaded Chromium absent");
      return launcher.launch({ headless: options.headless ?? true, args: [...(options.args ?? [])] });
    },
  } }));
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, {
    resize: async () => Buffer.from("jpeg"), log: () => assert.fail("fallback must produce a thumbnail"),
  });
  t.after(() => port.close());

  assert.equal((await port.capture({ url: "https://localhost:3101/" }))?.toString(), "jpeg");
  assert.deepEqual(launches, [
    { headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] },
    { headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"], channel: "chrome" },
  ]);
  assert.ok(calls.includes("goto:https://localhost:3101/:load:15000"));
  assert.ok(calls.includes("context-close"));
  await port.close();
  assert.equal(calls.at(-1), "browser-close");
});

test("default preview capture returns a placeholder when neither browser can launch", async t => {
  const launches: Array<{ channel?: string } | undefined> = [];
  t.mock.method(playwrightModuleLoader, "load", async () => ({ chromium: {
    async launch(options?: { channel?: string }) {
      launches.push(options);
      throw new Error("no browser installed");
    },
  } }));
  const logs: string[] = [];
  const port = createPlaywrightSitePreviewCapture({ imageCodec: new SharpImageTransformer() }, { log: message => logs.push(message) });
  t.after(() => port.close());

  assert.equal(await port.capture({ url: "https://localhost:3101/" }), null);
  assert.deepEqual(launches.map(options => options?.channel), [undefined, "chrome"]);
  assert.equal(logs.length, 1);
  // Report both failed launch choices and a next step, not the raw exception from the browser.
  assert.match(logs[0]!, /Neither bundled Chromium nor system Chrome could be launched/);
  assert.match(logs[0]!, /playwright install --with-deps chromium/);
  assert.doesNotMatch(logs[0]!, /no browser installed/);
});

test("a host with no desktop render bridge configured captures through headless Chromium", async () => {
  const { launcher, calls } = fakeLauncher();
  const port = createSitePreviewCaptureForHost({ imageCodec: new SharpImageTransformer() }, { env: {}, loadLauncher: async () => launcher, resize: async () => Buffer.from("jpeg") });

  assert.equal((await port.capture({ url: "https://localhost:3102/" }))?.toString(), "jpeg");
  assert.ok(calls.includes("goto:https://localhost:3102/:load:15000"), "the Chromium page loaded the site");
  await port.close();
  assert.equal(calls.at(-1), "browser-close");
});

test("a native capture failure with no injected logger warns on the console", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const port = createSitePreviewCaptureForHost({ imageCodec: new SharpImageTransformer() }, { capture: { async captureUrl() { throw new Error("bridge down"); } } });
  assert.equal(await port.capture({ url: "http://127.0.0.1:4200/" }), null);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0]?.arguments.join(" ") ?? "", /\[site-preview\] native capture failed.*bridge down/s);
});

test("a native capture with no injected resize stores a 640px JPEG via Sharp", async () => {
  const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background: "#336699" } }).png().toBuffer();
  const port = createSitePreviewCaptureForHost({ imageCodec: new SharpImageTransformer() }, { capture: { async captureUrl(input) {
    return { png, finalUrl: input.url, title: "", status: null, pageHeight: 800, capturedHeight: 800, blockedRequests: 0 };
  } } });
  const jpeg = await port.capture({ url: "http://127.0.0.1:4200/" });
  assert.ok(jpeg);
  const meta = await sharp(jpeg).metadata();
  assert.deepEqual({ format: meta.format, width: meta.width }, { format: "jpeg", width: 640 });
});

test("encodeJpeg downscales to maxWidth, keeps the aspect ratio, never enlarges, and returns real JPEG bytes", async () => {
  const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background: { r: 200, g: 10, b: 10 } } }).png().toBuffer();
  const shrunk = await encodeJpeg({ imageCodec: new SharpImageTransformer(), image: png, maxWidth: 640 });
  assert.deepEqual([shrunk.width, shrunk.height], [640, 400]);
  assert.equal((await sharp(shrunk.bytes).metadata()).format, "jpeg");
  const kept = await encodeJpeg({ imageCodec: new SharpImageTransformer(), image: png, maxWidth: 4000 });
  assert.deepEqual([kept.width, kept.height], [1280, 800]);
});

test("encodeJpeg honors an explicit quality instead of its default", async () => {
  const png = await sharp({ create: { width: 32, height: 20, channels: 3, background: { r: 200, g: 10, b: 10 } } }).png().toBuffer();
  const encoded = await encodeJpeg({ imageCodec: new SharpImageTransformer(), image: png, maxWidth: 32 }, { quality: 35 });
  assert.deepEqual([encoded.width, encoded.height], [32, 20]);
  assert.deepEqual(encoded.bytes, await sharp(png).jpeg({ quality: 35 }).toBuffer());
  assert.notDeepEqual(encoded.bytes, await sharp(png).jpeg({ quality: 72 }).toBuffer());
});

test("both preview engines discard HTTP error pages before resizing", async t => {
  const { launcher, calls } = fakeLauncher({ status: 404 });
  const options = { log: () => {}, resize: async () => Buffer.from("unexpected") };
  const deps = { imageCodec: new SharpImageTransformer() };
  const browser = createPlaywrightSitePreviewCapture(deps, { ...options, loadLauncher: async () => launcher });
  t.after(() => browser.close());
  const native = createSitePreviewCaptureForHost(deps, { ...options, capture: { async captureUrl(input) {
    return { png: Buffer.from("error"), finalUrl: input.url, title: "", status: 503, pageHeight: 800, capturedHeight: 800, blockedRequests: 0 };
  } } });
  for (const port of [browser, native]) assert.equal(await port.capture({ url: "https://localhost:3101/" }), null);
  assert.equal(calls.includes("shot:png"), false);
  assert.equal(calls.at(-1), "context-close");
});
