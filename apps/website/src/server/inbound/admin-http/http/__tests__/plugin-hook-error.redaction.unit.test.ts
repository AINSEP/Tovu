import assert from "node:assert/strict";
import test from "node:test";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { pluginHookFailedBody } from "../plugin-hook-error.js";

test("hook failures log fixed copy and preserve the public envelope without leaking credentials", (t) => {
  const key = "sk-" + "a".repeat(40);
  const error = new PluginHookFailedError("example", `provider refused key=${key}`);
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const body = pluginHookFailedBody(error);

  assert.deepEqual(body, { error: "a site plugin (example) refused this save; the content was not saved", code: "PLUGIN_HOOK_FAILED", pluginId: "example" });
  assert.equal(warnings.length, 1);
  const logged = String(warnings[0][0]);
  assert.equal(logged.includes(key), false);
  assert.ok(!logged.includes("provider refused"), "the raw plugin failure is private");
  assert.deepEqual(JSON.parse(logged), {
    level: "warn", event: "plugin.hook", errorCode: null,
    message: "[plugin-runtime] a site plugin (example) refused this save; the content was not saved",
  }, "the server log record carries only the fixed copy");
});
