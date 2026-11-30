import * as canonical from "@jini-ai/plugin-sdk";
import * as legacy from "@tovu/sdk"; // legacy alias: saved plugins keep this import.

const constants = {
  CONTENT_READ: "content.read", CONTENT_EXTEND: "content.extend", HOOKS_ATTACH: "hooks.attach",
  HTTP_ROUTE_REGISTER: "http.route.register", TOOLS_REGISTER: "tools.register", RENDER_CONTRIBUTE: "render.contribute",
};

function check({ condition, message }, _optional = {}) {
  if (!condition) throw new Error(message);
}

/** A real plugin entry, copied outside the runtime tree before import; no host-internal imports. */
export function checkPluginContract({ hostSdk }, _optional = {}) {
  check({ condition: canonical === legacy, message: "both aliases must expose the same host SDK namespace" });
  check({ condition: canonical.definePlugin === hostSdk.definePlugin, message: "plugin imports must reach the host SDK, never a plugin-local shadow" });
  for (const [name, value] of Object.entries(constants)) {
    check({ condition: canonical[name] === value, message: `host SDK capability ${name} changed` });
  }
  const hook = canonical.HOOK_CONTENT_ENTRY_BEFORE_SAVE;
  check({ condition: hook === "content.entry.beforeSave", message: "host SDK beforeSave hook changed" });
  const descriptor = canonical.HOOK_POINTS.find(entry => entry.name === hook);
  check({ condition: descriptor?.kind === "filter" && descriptor.capability === "hooks.attach" && descriptor.since === "0.1.0", message: "host SDK hook catalog lost its v1 filter contract" });
  const attachments = [];
  let setupCalls = 0;
  const definition = {
    setup(sdk) {
      setupCalls++;
      sdk.addFilter(hook, (entry, context) => ({ title: entry.title, plugin: context.pluginId }), { priority: -7 });
    },
  };
  const plugin = canonical.definePlugin(definition);
  check({ condition: plugin.definition === definition, message: "definePlugin must retain the definition identity" });
  check({ condition: setupCalls === 0, message: "definePlugin must not execute setup" });
  // The injected authoring port records exactly what a plugin gives the host, including priority.
  plugin.definition.setup({ addFilter: (...args) => attachments.push(args) });
  const [attachedHook, filter, options] = attachments[0] ?? [];
  const patch = filter?.({ title: "SDK witness" }, { pluginId: "sdk-witness", workspaceId: "witness" });
  check({ condition: setupCalls === 1 && attachments.length === 1 && attachedHook === hook && options?.priority === -7, message: "host SDK hook attachment priority was not preserved" });
  check({ condition: patch?.title === "SDK witness" && patch.plugin === "sdk-witness", message: "host SDK filter payload/context changed" });
  return { hook, priority: options.priority };
}

/** A shadow root package exists, so a deep import must fail its exports map, never enter the host. */
export async function checkDeepImports(_required, _optional = {}) {
  for (const specifier of ["@jini-ai/plugin-sdk/private", "@tovu/sdk/private"]) { // legacy alias
    try { await import(specifier); }
    catch (error) {
      if (error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") continue;
      throw new Error(`SDK deep import ${specifier} failed for a reason other than the exports boundary`);
    }
    throw new Error(`SDK deep import ${specifier} bypassed the exports boundary`);
  }
}
