import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { URL_NOTIFICATIONS_FILENAME, urlNotifier } from "../../url-notifier.js";

function sourceRoot(t: TestContext, { declaration }: { declaration?: object } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-url-notifier-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(root, "example-ping");
  fs.mkdirSync(plugin);
  fs.writeFileSync(path.join(plugin, "plugin.json"), JSON.stringify({ name: "example-ping" }));
  if (declaration) fs.writeFileSync(path.join(plugin, URL_NOTIFICATIONS_FILENAME), JSON.stringify(declaration));
  return root;
}

const valid = { schemaVersion: 1, id: "example-ping", label: "Example Ping", endpoint: "https://ping.example/submit" };

test("the service, its setting and its event come from the plugin's declaration", (t) => {
  assert.deepEqual(urlNotifier({ sourceRoot: sourceRoot(t, { declaration: valid }) }), {
    id: "example-ping", label: "Example Ping", endpoint: "https://ping.example/submit",
    namespace: "site.example-ping", eventName: "seo.example-ping.submit",
  });
});

test("without a declaring plugin there is no service to notify", (t) => {
  assert.equal(urlNotifier({ sourceRoot: sourceRoot(t) }), null);
});

test("an address that is not HTTPS is refused", (t) => {
  assert.throws(() => urlNotifier({ sourceRoot: sourceRoot(t, { declaration: { ...valid, endpoint: "http://ping.example/submit" } }) }), /endpoint/);
});

test("the bundled plugin keeps the setting and event names sites have stored", () => {
  const bundled = urlNotifier();
  assert.equal(bundled?.namespace, "site.indexnow");
  assert.equal(bundled?.eventName, "seo.indexnow.submit");
});
