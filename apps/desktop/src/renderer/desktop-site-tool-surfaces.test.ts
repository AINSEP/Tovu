import test from "node:test";
import assert from "node:assert/strict";
import { bindDesktopSiteToolSurfaces } from "./desktop-site-tool-surfaces.ts";

test("approval cards use an isolated proxy and main-process answers", async () => {
  const calls: unknown[] = [];
  let options!: Parameters<typeof bindDesktopSiteToolSurfaces>[0] extends { register: (options: infer O) => unknown } ? O : never;
  const dispose = () => {};
  assert.equal(bindDesktopSiteToolSurfaces({ hostOrigin: "null", getBridge: () => ({ answerSiteToolSurface: async input => { calls.push(input); return { delivered: true }; } }),
    register: input => { options = input; return dispose; } }), dispose);
  assert.equal(options.sandboxProxyUrl.protocol, "data:");
  assert.deepEqual(await options.onToolCall!({ name: "content.write", arguments: { __exchangeId: "e", decision: "confirm" } }), { delivered: true });
  assert.deepEqual(calls, [{ toolName: "content.write", params: { __exchangeId: "e", decision: "confirm" } }]);
});

test("a stale preload fails an approval visibly", async () => {
  let call!: NonNullable<Parameters<Parameters<typeof bindDesktopSiteToolSurfaces>[0]["register"]>[0]["onToolCall"]>;
  bindDesktopSiteToolSurfaces({ hostOrigin: "null", getBridge: () => undefined,
    register: options => { call = options.onToolCall!; return () => {}; } });
  await assert.rejects(async () => call({ name: "tool", arguments: {} }), /unavailable/);
});
