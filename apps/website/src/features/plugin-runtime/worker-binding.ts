import { readDefinedPlugin } from "@jini-ai/plugins/runtime/plugin-export";
import type { ClaimMode, PluginSdkBinding } from "@jini-ai/plugins/host";
import type { StartTier2WorkerRequired } from "@jini-ai/plugins/host/worker";
import { definePlugin, HOOK_POINTS, HOOK_CONTENT_ENTRY_BEFORE_SAVE, type PluginSdk } from "@tovu/sdk"; // legacy alias: the bundled backing package.
import { createPluginInvocationCoreDeps } from "./invocation-core-deps.js";

/** How each host hook point arbitrates several plugins. */
const PLUGIN_HOOK_SEMANTICS: Readonly<Record<string, ClaimMode>> = {
  [HOOK_CONTENT_ENTRY_BEFORE_SAVE]: "shared",
};

/** The SDK's complete product payload is guaranteed by Tovu's post/preview ports. Jini carries
 * its generic envelope unchanged; these assertions bridge that narrower type without rebuilding
 * or copying the SDK. The SDK builder is identity because @tovu/sdk defines types and definePlugin. */
const pluginSdkBinding: PluginSdkBinding = {
  hookIds: HOOK_POINTS.map((hook) => hook.name),
  beforeSaveHook: HOOK_CONTENT_ENTRY_BEFORE_SAVE,
  hookSemantics: PLUGIN_HOOK_SEMANTICS,
  // @tovu/sdk blocks package.json deep imports (ADR-005); bump with packages/sdk/package.json.
  runtimeSdkVersion: "0.1.0",
  readDefinedPlugin: ({ moduleValue }) => readDefinedPlugin({ moduleValue }) as unknown as ReturnType<PluginSdkBinding["readDefinedPlugin"]>,
  buildSdk: ({ sdk }) => sdk,
  definePlugin: (definition) => definePlugin(definition as unknown as { setup(sdk: PluginSdk): void | Promise<void> }) as unknown as ReturnType<PluginSdkBinding["definePlugin"]>,
};

/** Fresh workers have a bounded startup budget. Share only the SDK and invocation inputs with
 * them so the archive reader and install policy stay on the host's side of the worker boundary. */
export const pluginWorkerBinding: StartTier2WorkerRequired["binding"] = {
  pluginSdkBinding,
  createInvocationCoreDeps: createPluginInvocationCoreDeps as unknown as StartTier2WorkerRequired["binding"]["createInvocationCoreDeps"],
};
