# Tovu Cloud check · houserules

Base revision `a415129968ebbf272ef5de100d81f290f2e40d97`. Ran on Node 24.22.1 after sourcing `/workspace/.tovu-build/env.sh`.

The first test attempt found stale `@tovu/contracts` output and missing Tovu-side links. I rebuilt `@tovu/contracts`, started the existing local PostgreSQL test service, and refreshed Tovu’s links to the preinstalled Jini checkout at `5ba32bed7`. The linked package manifests report 0.7.4. The npm registry returned no match for `@jini-ai/daemon@0.7.5`, so this run verifies the linked checkout.

FIXED a companion case in `apps/admin/src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts`. The rapid thinking-toggle reversal fixture now starts with a flip from the enabled owner default and reverses to enabled. The ledger and optimistic-state assertions still require both writes and the final default state.

## Brief results

| Listed test or file | Test file | Result |
| --- | --- | --- |
| defaults the dock's runtime toggles ON | `apps/admin/src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts` | PASS now |
| defaults thinking and usage display ON | `apps/admin/src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts` | PASS now |
| src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts > defaults the dock's runtime toggles ON | `apps/admin/src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts` | PASS now |
| src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts > defaults thinking and usage display ON | `apps/admin/src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts` | PASS now |
| a turn snapshots the tracked site and projects fresh owner grants into Claude arguments and the overlay | `apps/desktop/src/desktop-agent-turn-policy.test.ts` | PASS now |
| A cancelled delegated confirmation executes zero times and rejects late approval | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | PASS now |
| An expired delegated confirmation executes zero times and rejects late approval | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | PASS now |
| G3 remembered: delivery ignores a forged always choice and asks on every call | `apps/website/src/assistant/__tests__/mcp-federation.remembered-approvals.test.ts` | PASS now |
| G3 remembered: delivery ignores a forged chat choice and asks on every call | `apps/website/src/assistant/__tests__/mcp-federation.remembered-approvals.test.ts` | PASS now |
| G3 remembered: delivery ignores existing matching chat and Always allow grants | `apps/website/src/assistant/__tests__/mcp-federation.remembered-approvals.test.ts` | PASS now |
| G3 remembered: publication requires each call's approval and never offers a remembered scope | `apps/website/src/assistant/__tests__/mcp-federation.remembered-approvals.test.ts` | PASS now |
| OD-4: Chrome is off by default from both owners of the default | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.browser-lease.integration.test.ts` | PASS now. The base branch renamed it to “Chrome defaults ON in both the registered definition and the unreadable-ledger fallback (owner 2026-11-30)”. |
| a cancelled write call changes nothing and requests no token | `apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.security.test.ts` | PASS now |
| a confirmed write tool call runs end to end through the registry, approval owner and host capabilities | `apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.vertical-slice.test.ts` | PASS now |
| a connectionRef inside payload data is data: the card shows the call's own account and the write runs | `apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.security.test.ts` | PASS now |
| a declined policy-gated call returns the host's result verbatim and sends nothing | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a local env kill switch locks the owner's switches with a reason instead of snapping back | `apps/website/src/server/inbound/admin-http/routes/system/__tests__/assistant-subagents.test.ts` | PASS now |
| a policy-gated call abandoned while the card was open is not sent | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a policy-gated call asks the host with the full, destructive publication request | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a policy-gated call re-checks liveness and permission before asking, then Jini re-checks after approval | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a policy-gated call with no host confirmer is refused after the checks and nothing is sent | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a policy-gated card lists schema-declared and argument-derived write-shaped inputs | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a remote declaring publication loses reviewed read-only metadata | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| a surface whose declaration changed before confirmation is refused, and its handler never runs | `apps/website/src/features/agent-plugins/executable-tools/__tests__/admin-action-tools.test.ts` | PASS now |
| a write call refuses when no human can be asked, and nothing runs | `apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.security.test.ts` | PASS now |
| a write tool asks through the process's confirmation transport, with the plugin's disclosed rows | `apps/website/src/server/runtime/composition/__tests__/installed-extension-tools.executable-tools.test.ts` | PASS now |
| agent_plugins_update: catalog and risk match the install tool; approval always asks | `apps/website/src/features/agent-plugins/__tests__/unit/install-tool-update.unit.test.ts` | PASS now |
| agent_plugins_update: without a human confirmation an enabled plugin is not updated | `apps/website/src/features/agent-plugins/__tests__/unit/install-tool-update.unit.test.ts` | PASS now |
| an account switched after confirmation is refused at token time, so the write never runs | `apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.security.test.ts` | PASS now |
| an approved policy-gated call is sent once, with the approved arguments, without a second card | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| an executable plugin tool in family agent-plugin-write is classified publish/policy | `apps/website/src/contracts/headless/__tests__/assistant-tool-approval-policy.unit.test.ts` | PASS now |
| an operator with no stored row reads the defaults from the default layer | `apps/website/src/features/settings/__tests__/admin-interface.unit.test.ts` | PASS now |
| apps/website/src/platform/db/migrations/__tests__/archive-legacy-commerce.test.ts | `apps/website/src/platform/db/migrations/__tests__/archive-legacy-commerce.test.ts` | PASS now |
| assistant runtime preference: useClaudeInChrome is a per-person boolean defaulting ON (owner decision 2026-11-30) | `apps/website/src/features/settings/__tests__/admin-interface.unit.test.ts` | PASS now |
| bridge approval still waits for a person's cancel card answer | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | PASS now |
| bridge approval still waits for a person's confirm card answer | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | PASS now |
| change_sets_revert: no channel or a cancelled confirmation leaves the applied edit intact | `apps/website/src/features/change-sets/__tests__/tool-registrations.test.ts` | PASS now |
| disable while confirmation is pending prevents execution; a refresh removes every admin tool | `apps/website/src/features/agent-plugins/executable-tools/__tests__/admin-action-tools.test.ts` | PASS now |
| every admin execution path receives the same vendor-neutral learning pointer | `apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts` | PASS now |
| federateSession enumerates the session once and registers through the host policy adapter | `apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | PASS now |
| fresh and resumed in-app launches honor user MCP false and disclose native permissions | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.session-resume-wiring.unit.test.ts` | PASS now |
| fresh and resumed in-app launches honor user MCP true and disclose native permissions | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.session-resume-wiring.unit.test.ts` | PASS now |
| fresh and resumed in-app launches honor user MCP undefined and disclose native permissions | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.session-resume-wiring.unit.test.ts` | PASS now |
| host bridge approval cannot authorize a confirmation-required action without a human channel | `apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | PASS now |
| n06: send_email card marks permanent deletion accurately | `apps/website/src/assistant/mcp-federation/__tests__/confirmation-policy.unit.test.ts` | PASS now |
| only read, edit and trash run directly; every other or unknown class asks | `apps/website/src/contracts/headless/__tests__/assistant-tool-approval-policy.unit.test.ts` | PASS now |
| publish_content_publish opens the approval card before any publish when the policy asks | `apps/website/src/features/publish-content/__tests__/publish-tool.test.ts` | PASS now |
| registers the three Chat settings → Display keys per operator with the owner's defaults | `apps/website/src/features/settings/__tests__/admin-interface.unit.test.ts` | PASS now |
| security: an admin action whose account is switched while its approval waits is refused at token time | `apps/website/src/features/agent-plugins/executable-tools/__tests__/admin-action-tools.test.ts` | PASS now |
| security: capabilities an assistant-run admin action kept cannot reach its confirmed account from a later read | `apps/website/src/features/agent-plugins/executable-tools/__tests__/capability-lifetime.security.test.ts` | PASS now |
| security: the composition gives the assistant's tool registrar and the admin screen's connections ONE frozen-account map, so an admin action the assistant runs is pinned | `apps/website/src/server/runtime/composition/__tests__/agent-plugin-connections.vertical-slice.test.ts` | PASS now |
| tab wrapping defaults ON in the registered interface definition | `apps/website/src/features/settings/__tests__/admin-interface.unit.test.ts` | PASS now |
| the commerce runtime receives the route authorizer and an askHuman that shows the verified-outcome card, resolving with the human decision | `apps/website/src/server/runtime/composition/__tests__/tool-catalog-commerce-confirm.unit.test.ts` | PASS now |
| the real commerce card shows stored facts and decline writes no payment state | `apps/website/src/server/runtime/composition/__tests__/commerce-attention.unit.test.ts` | PASS now |
| vendor neutrality end to end: a second provider plugin connects, stores sealed tokens, runs a confirmed write tool, a surface action and a push form delivery | `apps/website/src/server/runtime/composition/__tests__/agent-plugin-connections.vertical-slice.test.ts` | PASS now |
| write defaults to the existing confirmation card and returns the screen handler URL only after confirmation | `apps/website/src/features/agent-plugins/executable-tools/__tests__/admin-action-tools.test.ts` | PASS now |

## Test commands and final counts

Run from the Tovu root after sourcing `/workspace/.tovu-build/env.sh`. Parenthesized commands enter `apps/admin`.

| Command | Passed | Failed | Skipped | Cancelled | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| `(cd apps/admin && npx vitest run src/components/AssistantDock/__tests__/use-assistant-runtime-preferences.hooks.unit.test.ts)` | 7 | 0 | 0 | 0 | 0 |
| `(cd apps/admin && npx vitest run src/components/AssistantDock/__tests__/use-chat-display-preferences.hooks.unit.test.ts)` | 14 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/desktop/src/desktop-agent-turn-policy.test.ts` | 14 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/assistant/__tests__/mcp-federation.remembered-approvals.test.ts` | 30 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/assistant/mcp-federation/__tests__/confirmation-policy.unit.test.ts` | 33 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/assistant/mcp-federation/__tests__/registrations.host-policy.unit.test.ts` | 31 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/contracts/headless/__tests__/assistant-tool-approval-policy.unit.test.ts` | 18 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/agent-plugins/__tests__/unit/install-tool-update.unit.test.ts` | 10 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/agent-plugins/executable-tools/__tests__/admin-action-tools.test.ts` | 10 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/agent-plugins/executable-tools/__tests__/capability-lifetime.security.test.ts` | 2 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.security.test.ts` | 18 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/agent-plugins/executable-tools/__tests__/executable-tools.vertical-slice.test.ts` | 1 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/change-sets/__tests__/tool-registrations.test.ts` | 10 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/publish-content/__tests__/publish-tool.test.ts` | 52 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/settings/__tests__/admin-interface.unit.test.ts` | 12 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/platform/db/migrations/__tests__/archive-legacy-commerce.test.ts` | 11 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/admin-http/routes/system/__tests__/assistant-subagents.test.ts` | 17 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.browser-lease.integration.test.ts` | 14 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.session-resume-wiring.unit.test.ts` | 23 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/assistant/__tests__/agent-daemon-server.typed-tools.integration.test.ts` | 13 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/agent-plugin-connections.vertical-slice.test.ts` | 10 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/commerce-attention.unit.test.ts` | 17 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/installed-extension-tools.executable-tools.test.ts` | 9 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts` | 17 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/tool-catalog-commerce-confirm.unit.test.ts` | 2 | 0 | 0 | 0 | 0 |
| **Total** | 395 | 0 | 0 | 0 | |

Earlier attempts used the commands in the table above. Subsequent rows replace earlier runs of the same file in the totals.

| Attempt | Files run | Commands with nonzero exit |
| --- | ---: | ---: |
| initial | 22 | 14 |
| prepared | 25 | 0 |
