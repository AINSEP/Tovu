import type { ToolDescriptor, ToolRegistry } from "@jini-ai/core";

import { isChatToolAllowed } from "./assistant-permanent-deletes-policy.js";
import type { createChatDeleteScope } from "./permanent-delete-tool-gate.js";

/** Stable discovery-filter port of `createChatDeleteScope`'s scope. */
type ChatDeleteDiscoveryScope = Pick<ReturnType<typeof createChatDeleteScope>, "policy">;

// Discovery view only: Jini authorizes invocations against the inner registry's WeakMap
// identity. Executors must use `registry`, never this filtered view.
export function createDiscoveryRegistry(
  { registry, deleteScope }: { readonly registry: ToolRegistry; readonly deleteScope: ChatDeleteDiscoveryScope },
  _optional = {},
): ToolRegistry & { listForModel: NonNullable<ToolRegistry["listForModel"]> } {
  const allowed = ({ id }: ToolDescriptor) => isChatToolAllowed({ toolId: id, policy: deleteScope.policy() });
  return {
    register: registry.register,
    has: ({ toolId }) => registry.has({ toolId }) && isChatToolAllowed({ toolId, policy: deleteScope.policy() }),
    list: (...args) => registry.list(...args).filter(allowed),
    // Use the original registrations' visibility hooks before projecting out the disabled delete tools.
    listForModel: async ({ principal }) => (await (registry.listForModel?.({ principal }) ?? registry.list({}))).filter(allowed),
  };
}
