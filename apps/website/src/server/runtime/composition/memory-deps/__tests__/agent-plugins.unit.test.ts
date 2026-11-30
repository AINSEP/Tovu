import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { mock, test } from "node:test";

const lifecycle = await import("#src/features/agent-plugins/lifecycle");
type LifecycleOptions = NonNullable<Parameters<typeof lifecycle.createTovuAgentPluginLifecycle>[1]>;
const handed: LifecycleOptions[] = [];
// Record the factory boundary while retaining the real lifecycle implementation.
mock.module("#src/features/agent-plugins/lifecycle", { namedExports: { ...lifecycle,
  createTovuAgentPluginLifecycle: (required: Parameters<typeof lifecycle.createTovuAgentPluginLifecycle>[0], optional: LifecycleOptions) => {
    handed.push(optional);
    return lifecycle.createTovuAgentPluginLifecycle(required, optional);
  },
} });
const { composeMemoryAgentPlugins } = await import("../slices/agent-plugins.js");
type Root = ReturnType<Parameters<typeof composeMemoryAgentPlugins>[0]["routeDeps"]>;

test("memory plugin admission refuses an absent host, then uses each current host with the exact plugin identity", async () => {
  let host: Root["pluginHost"] | undefined;
  let reads = 0;
  const admitted: unknown[] = [];
  const installs: string[] = [];
  handed.length = 0;
  composeMemoryAgentPlugins({ routeDeps: () => { reads++; return { pluginHost: host } as unknown as Root; } });
  assert.equal(reads, 0, "composition must not read the unfinished root");
  assert.equal(handed.length, 1);
  const admit = handed[0]?.identityAdmission;
  assert.ok(admit);
  const run = async () => { installs.push("installed"); return "installed"; };
  assert.throws(() => admit({ id: "gallery", localId: "local-gallery", run } as Parameters<typeof admit>[0]),
    { name: "Error", message: "agent plugin installation has no plugin host" });
  assert.deepEqual(installs, []);

  host = { withInstallIdentity: async (input: { candidate: unknown; run: () => Promise<string> }) => {
    admitted.push({ host: "first", candidate: input.candidate, run: input.run });
    return input.run();
  } } as unknown as Root["pluginHost"];
  assert.equal(await admit({ id: "gallery", localId: "local-gallery", run } as Parameters<typeof admit>[0]), "installed");
  host = { withInstallIdentity: async (input: { candidate: unknown; run: () => Promise<string> }) => {
    admitted.push({ host: "second", candidate: input.candidate, run: input.run });
    return input.run();
  } } as unknown as Root["pluginHost"];
  assert.equal(await admit({ id: "reader", localId: "local-reader", run } as Parameters<typeof admit>[0]), "installed");
  assert.deepEqual(admitted, [
    { host: "first", candidate: { id: "gallery", localId: "local-gallery", family: "agent-plugin" }, run },
    { host: "second", candidate: { id: "reader", localId: "local-reader", family: "agent-plugin" }, run },
  ]);
  assert.deepEqual(installs, ["installed", "installed"]);
  assert.equal(reads, 3);
});
