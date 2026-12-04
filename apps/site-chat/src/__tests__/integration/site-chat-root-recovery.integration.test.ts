import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { act, installDom } from "../react-dom-harness";
import { siteAssistantSessionStore } from "../../session-store";

const cssHooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (context.format === "commonjs" && url.startsWith("file:")) {
      return { format: context.format, source: readFileSync(new URL(url)), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => cssHooks.deregister());

test("the visitor mount contains a widget render failure, records a private reference and retries locally", async t => {
  const { dom, restore } = installDom({
    html: '<main><button id="site-action">Site action</button></main><div id="tovu-site-assistant-root"></div>',
  }, { url: "https://site.test/" });
  const { document } = dom.window;
  const sendBeacon = t.mock.fn(() => true);
  Object.defineProperty(dom.window.navigator, "sendBeacon", { value: sendBeacon });
  const local = t.mock.method(console, "error", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const clicked = t.mock.fn();
  document.getElementById("site-action")!.addEventListener("click", clicked);
  // With no analytics opt-in, the chat widget must remain local even when its real render throws.
  const failure = t.mock.method(siteAssistantSessionStore, "load", () => {
    throw new Error("PRIVATE VISITOR TRANSCRIPT");
  });
  let entry: typeof import("../../main") | undefined;
  t.after(async () => {
    try { await act(async () => entry?.mountedRoot.unmount()); }
    finally { restore(); }
  });

  await act(async () => { entry = await import("../../main"); });
  const widget = document.getElementById("tovu-site-assistant-root")!;
  const recovery = widget.querySelector('[role="alert"]');
  assert.match(recovery?.textContent ?? "", /Site chat could not open\. Reference ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/);
  assert.equal(dom.window.getComputedStyle(recovery!).position, "fixed");
  const [reference] = recovery!.textContent!.match(/ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}/)!;
  assert.equal(local.mock.callCount(), 1);
  assert.match(JSON.stringify(local.mock.calls[0]!.arguments), new RegExp(reference));
  assert.doesNotMatch(JSON.stringify(local.mock.calls[0]!.arguments), /PRIVATE VISITOR TRANSCRIPT/);
  document.getElementById("site-action")!.click();
  assert.equal(clicked.mock.callCount(), 1);

  failure.mock.restore();
  await act(async () => recovery!.querySelector("button")!.click());
  assert.equal(widget.querySelector('[role="alert"]'), null);
  assert.ok(widget.querySelector('button[aria-label="Chat with this site"]'));
  assert.equal(local.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(sendBeacon.mock.callCount(), 0);
});
