import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderSiteChatComparisonPage } from "../chat-comparison-html.js";

test("comparison reads initial readiness and reports a later widget load failure", t => {
  const html = renderSiteChatComparisonPage({}).replace(/ src="\/__compare[^"]+"/g, "");
  const dom = new JSDOM(html, { url: "https://example.test", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const deadline = t.mock.method(dom.window, "setTimeout", (_callback: () => void) => 1);
  const frames = Array.from(document.querySelectorAll("iframe"));
  for (const frame of frames) {
    frame.contentDocument!.body.innerHTML = '<div id="tovu-site-assistant-root" data-compare-ready="true"></div>';
  }

  dom.window.eval(document.querySelector("script")!.textContent!);
  const button = document.querySelector<HTMLButtonElement>("#compare-send")!;
  const status = document.getElementById("compare-status")!;
  assert.equal(button.disabled, false, "frames can be ready before the parent script starts");
  assert.equal(status.textContent, "Both widgets ready.");
  assert.equal(deadline.mock.callCount(), 0);

  const message = document.querySelector<HTMLTextAreaElement>("#compare-message")!;
  message.value = "   ";
  button.click();
  assert.equal(message.validationMessage, "Enter a message before sending.");
  assert.equal(status.textContent, "Both widgets ready.");
  message.value = "Hello";
  message.dispatchEvent(new dom.window.Event("input"));
  assert.equal(message.validationMessage, "");

  frames[1]!.contentDocument!.body.replaceChildren();
  frames[1]!.dispatchEvent(new dom.window.Event("load"));
  assert.equal(button.disabled, true);
  assert.match(status.textContent!, /Loading/);
  assert.equal(deadline.mock.callCount(), 1);
  const timeout = deadline.mock.calls[0]!.arguments[0];
  assert.equal(typeof timeout, "function");
  if (typeof timeout === "function") timeout();
  assert.match(status.textContent!, /did not load/);
});
