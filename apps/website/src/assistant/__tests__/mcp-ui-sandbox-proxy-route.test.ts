import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import express from "express";

import { SANDBOX_PROXY_HTML } from "@jini-ai/ui/mcp-ui/surfaces";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { MCP_UI_SANDBOX_PROXY_PATH, registerMcpUiSandboxProxyRoute } from "../mcp-ui-sandbox-proxy-route.js";

/**
 * @file Route-level tests for the MCP-UI sandbox proxy page (`mcp-ui-sandbox-proxy-route.ts`).
 *
 * Every MCP-UI surface (`assistant_ask_choice`'s form included) failed to render because nothing
 * served this page — `@mcp-ui/client`'s `AppFrame` points an iframe at it and times out after 10s
 * with no response. These tests pin the route's contract directly against the byte-identical
 * `SANDBOX_PROXY_HTML` constant this route re-serves.
 *
 * `AssistantDock.tsx` USED TO name this route's path directly (`new URL("/mcp-ui/sandbox-proxy.html",
 * globalThis.location.origin)`), and an earlier version of this file pinned that hardcode by reading
 * `AssistantDock.tsx` off disk. The 2026-09-03 admin-origin-authority fix moved the admin dock onto
 * `buildAssistantMcpUiSandboxProxyUrl` (a `data:` URL) instead — see this route's own module doc —
 * so that pinning no longer applies to this route at all. The test below
 * replaces it: it pins that `AssistantDock.tsx` does NOT reintroduce the same-origin hardcode, reading
 * `AssistantDock.tsx` off disk for the same reason the old pinning did (no shared module either side
 * can import a literal from). Since 2bed72a13 the dock's owned renderer hook builds that URL;
 * check the hook and its provider wiring too so moving registration cannot hide a regression.
 */

/** Website cannot import admin runtime modules; inspect the dock and its renderer owner directly. */
const ASSISTANT_DOCK_PATH = fileURLToPath(
  new URL("../../../../../apps/admin/src/components/AssistantDock/AssistantDock.tsx", import.meta.url),
);
const ASSISTANT_DOCK_RENDERER_PATH = fileURLToPath(
  new URL("../../../../../apps/admin/src/components/AssistantDock/hooks/use-dock-renderer-registry.hooks.ts", import.meta.url),
);

function buildApp(): express.Express {
  const app = express();
  registerMcpUiSandboxProxyRoute(app);
  return app;
}

test("MCP_UI_SANDBOX_PROXY_PATH is unchanged", () => {
  assert.equal(MCP_UI_SANDBOX_PROXY_PATH, "/mcp-ui/sandbox-proxy.html");
});

test("AssistantDock.tsx no longer builds its iframe URL as a same-origin route — the admin-origin-authority fix", () => {
  const dockSource = readFileSync(ASSISTANT_DOCK_PATH, "utf8");
  const rendererSource = readFileSync(ASSISTANT_DOCK_RENDERER_PATH, "utf8");

  assert.ok(
    !/new URL\("([^"]+)", globalThis\.location\.origin\)/.test(dockSource + rendererSource),
    "AssistantDock.tsx has reintroduced a same-origin sandboxProxyUrl hardcode — this is exactly the " +
      "admin-origin-authority gap the 2026-09-03 fix closed (see mcp-ui-sandbox-proxy-route.ts's " +
      "module doc); it must build sandboxProxyUrl via " +
      "buildAssistantMcpUiSandboxProxyUrl (a data: URL) instead",
  );
  assert.ok(
    // why: the data:-URL builder is now injected (`buildSandboxProxyDataUrl` from @jini-ai/ui) rather than imported inside Jini's helper.
    rendererSource.includes("const assistantMcpUiSandboxProxyUrl = buildAssistantMcpUiSandboxProxyUrl({ hostOrigin: globalThis.location.origin, buildSandboxProxyDataUrl });"),
    "the dock's renderer owner must build sandboxProxyUrl via buildAssistantMcpUiSandboxProxyUrl",
  );
  assert.ok(rendererSource.includes("sandboxProxyUrl: assistantMcpUiSandboxProxyUrl,"));
  assert.ok(rendererSource.includes('import { buildSandboxProxyDataUrl } from "@jini-ai/ui/mcp-ui/surfaces";'));
  assert.ok(dockSource.includes('import { useDockRendererRegistry } from "./hooks/use-dock-renderer-registry.hooks";'));
  // why: custom hooks are injected, not called in components — the dock now hands the registry hook
  // to Jini's `bindAssistantDockState`, which calls it and binds `extEventRendererRegistry` itself.
  assert.match(dockSource, /bindAssistantDockState\(\{[\s\S]*?hooks: \{[\s\S]*?\n {4}useDockRendererRegistry,\n/);
});

test("GET returns 200, html content-type, and the exact SANDBOX_PROXY_HTML body", async (t) => {
  const baseUrl = await startTestServer(buildApp(), t);

  const res = await fetch(`${baseUrl}${MCP_UI_SANDBOX_PROXY_PATH}`);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /html/);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(body, SANDBOX_PROXY_HTML, "must be byte-identical to the constant, not a hand-copied substring");
});

test("GET is reachable with no principal header or session cookie at all", async (t) => {
  const baseUrl = await startTestServer(buildApp(), t);

  const res = await fetch(`${baseUrl}${MCP_UI_SANDBOX_PROXY_PATH}`);

  assert.equal(res.status, 200, "the iframe navigates here before any handshake exists");
});

test("GET carries the exact framing-protection headers", async (t) => {
  const baseUrl = await startTestServer(buildApp(), t);

  const res = await fetch(`${baseUrl}${MCP_UI_SANDBOX_PROXY_PATH}`);
  await res.text();

  assert.equal(
    res.headers.get("content-security-policy"),
    "frame-ancestors 'self'",
    "must be the exact policy: 'self' permits the admin app's own iframe, DENY/'none' would break it",
  );
  assert.equal(
    res.headers.get("x-frame-options"),
    "SAMEORIGIN",
    "defence in depth for browsers predating frame-ancestors; DENY would break the same-origin iframe",
  );
});

test("the served body only accepts sandbox-resource-ready from its own host window", async (t) => {
  const baseUrl = await startTestServer(buildApp(), t);

  const body = await (await fetch(`${baseUrl}${MCP_UI_SANDBOX_PROXY_PATH}`)).text();

  assert.ok(
    body.includes("return event.source === host && event.origin === hostOrigin;"),
    "the installed @jini-ai/ui dist is stale — it serves a proxy page that document.write()s HTML from any origin",
  );
  assert.ok(
    !body.includes(`params: {} }, "*")`),
    "the ready notification must be addressed to the host origin, never broadcast to any framer",
  );
});

test("executing the served sandbox script rejects foreign windows and origins and accepts its host", () => {
  let handler: express.RequestHandler | undefined;
  registerMcpUiSandboxProxyRoute({ get: (path: string, callback: express.RequestHandler) => {
    assert.equal(path, MCP_UI_SANDBOX_PROXY_PATH);
    handler = callback;
  } } as unknown as express.Express);
  let body = "";
  const response = {
    set: () => response,
    type: () => response,
    send: (html: string) => { body = html; return response; },
  };
  assert.ok(handler);
  handler({} as express.Request, response as unknown as express.Response, assert.fail);
  assert.equal(body, SANDBOX_PROXY_HTML);
  const baseUrl = "https://admin.example";
  const scripts = [...body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, "the served page must install its message listener");
  const listeners: Array<(event: { source: unknown; origin: string; data: unknown }) => void> = [];
  const clickListeners: typeof listeners = [];
  const writes: string[] = [];
  const documentCalls: string[] = [];
  const notifications: Array<{ message: unknown; origin: string }> = [];
  const host = { postMessage: (message: unknown, origin: string) => notifications.push({ message, origin }) };
  const context = {
    window: {
      parent: host,
      location: { origin: baseUrl },
      addEventListener: (type: string, listener: typeof listeners[number]) => {
        // Jini 3ed61633 installs link forwarding after trusted HTML replaces the document.
        if (type === "click") { clickListeners.push(listener); return; }
        assert.equal(type, "message");
        listeners.push(listener);
      },
    },
    document: {
      open: () => documentCalls.push("open"),
      write: (html: string) => { documentCalls.push("write"); writes.push(html); },
      close: () => documentCalls.push("close"),
    },
  };
  for (const script of scripts) runInNewContext(script[1]!, context);
  assert.ok(listeners.length > 0);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0]!.origin, baseUrl);
  assert.equal((notifications[0]!.message as { method: string }).method, "ui/notifications/sandbox-proxy-ready");

  const data = { method: "ui/notifications/sandbox-resource-ready", params: { html: "<p>trusted resource</p>" } };
  for (const listener of listeners) {
    listener({ source: {}, origin: baseUrl, data }); // same origin, different window
    listener({ source: host, origin: "https://attacker.example", data }); // host window, different origin
  }
  assert.deepEqual(documentCalls, [], "untrusted messages must not open or write the document");
  assert.deepEqual(writes, []);
  assert.equal(clickListeners.length, 0, "untrusted messages must not install guest link forwarding");
  for (const listener of listeners) listener({ source: host, origin: baseUrl, data });
  assert.deepEqual(documentCalls, ["open", "write", "close"]);
  assert.deepEqual(writes, ["<p>trusted resource</p>"]);
  assert.equal(clickListeners.length, 1, "trusted content installs the guest link forwarder");
});
