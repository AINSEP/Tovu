import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { installServerLogCapture } from "../../../../website/src/platform/server-logs/index.ts";

test("desktop installs Tovu's redacting console before boot can report a failure", () => {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const capture = source.indexOf("installServerLogCapture({");
  assert.ok(capture >= 0, "desktop errors need the same application-key redaction as the server");
  assert.ok(capture < source.indexOf("await initializeStartupSecrets("), "the first boot rejection can contain a secret");
});

test("the desktop console binding redacts error objects and interpolated messages", t => {
  const output = t.mock.method(console, "error", () => {});
  const uninstall = installServerLogCapture({ environment: "desktop" });
  t.after(uninstall);
  const secret = "tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET";
  console.error(new Error(`Cannot stop the service: ${secret}`));
  console.error(`Cannot stop the service: ${secret}`);
  assert.equal(output.mock.callCount(), 2);
  for (const call of output.mock.calls) {
    const text = call.arguments.map(String).join(" ");
    assert.match(text, /Cannot stop the service/);
    assert.match(text, /tovu_ak_0123456789ab\./);
    assert.doesNotMatch(text, /SECRETSECRETSECRETSECRET/);
  }
});
