import type { ApprovalPreconditionPort, ToolRegistration, ToolContributions } from "@jini-ai/core";

/**
 * @file The boot-installed registry a first-party (or, eventually, policy-checked third-party)
 * feature contributes its AI tools into, instead of `assistant/tool-registrations.ts` importing
 * that feature's `build*Registrations`/`*DerivedRisk` by name.
 *
 * Generic registry semantics are owned by `@jini-ai/core/contribution-registry`.
 *
 * NOT "register on import" side-effect magic: nothing in this file, or in any feature's own
 * `contribute<Domain>Tools()` function, runs merely because that feature's module was imported.
 * Every registration is an explicit call, made by a composition root (today:
 * `server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors`, and the two real boot
 * paths that call it — `server/inbound/assistant/agent-daemon-server.ts` and
 * `server/runtime/composition/modules/assistant-byok.ts`) — the same posture `mcp-federation/presets.ts`'s registrars
 * established for MCP federation.
 *
 * Why `assistant/` owns this file rather than `server/`: `AssistantToolRegistryDeps` (the deps bag
 * every contributor's `build` reads) binds these generic contracts in `tool-registrations.ts`
 * from every domain's own `*ToolDeps`
 * interface via TYPE-ONLY imports in `tool-registrations.ts` — erased at compile time, so they
 * never register as runtime module edges (`check:architecture`'s "module cycles"/"largest SCC"
 * metrics are computed on the runtime-only graph). Moving that type assembly into `server/` would
 * force `assistant` to depend back on the server composition root. Keeping host contracts
 * inside `assistant/` allows one-way feature contributions without importing features by value.
 *
 * Duplicate-tool-id and risk-classification checks remain owned by
 * `tool-registrations.ts`'s assembly, rather than the contribution registry.
 */

/** The two ordered registries belong to one composition root, never shared across workspaces. */
export interface AssistantToolContributions<TDeps, TSurfaces> extends ToolContributions<TDeps, TSurfaces> {
  /** Host binds CMS target lookup to its existing domain services; assistant has no feature value edge. */
  contentTargetInputs?: (input: { registrations: readonly ToolRegistration[]; routeDeps: TDeps;
    beforeLookup?: import("./content-target-inputs.js").ContentTargetDeps["beforeLookup"] }, options?: Record<string, never>) => ToolRegistration[];
  /** Host binds each asking action's revision reader, by tool id, to the domain state it changes,
   *  so the approval card is checked against that state again before the action runs. */
  approvalPreconditions?: (input: { routeDeps: TDeps }, options?: Record<string, never>) => Readonly<Record<string, ApprovalPreconditionPort>>;
}
