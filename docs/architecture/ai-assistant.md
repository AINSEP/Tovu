# AI assistant

The site server builds one admin command surface for provider calls and daemon requests. The public widget has its own visitor policy. Start at [`apps/website/src/server/runtime/composition/http-app/mount-assistant.ts`](../../apps/website/src/server/runtime/composition/http-app/mount-assistant.ts) and [`apps/website/src/server/runtime/composition/modules/site-assistant-turn.ts`](../../apps/website/src/server/runtime/composition/modules/site-assistant-turn.ts). Paths below start at `apps/website/src/` unless marked otherwise.

## From a feature to a callable tool

1. [`server/runtime/composition/modules/assistant-byok.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-byok.ts) installs first-party contributors before building the default command surface. Find a domain in [`server/runtime/composition/tool-catalog-manifest.ts`](../../apps/website/src/server/runtime/composition/tool-catalog-manifest.ts). For example, search there for `contributeThemesTools` and follow it to [`features/theme/tool-registrations.ts`](../../apps/website/src/features/theme/tool-registrations.ts).
2. [`assistant/tool-registrations.ts`](../../apps/website/src/assistant/tool-registrations.ts) combines domain slices and injected contributors, checks for duplicate handlers and appends derived registrations. It applies permission, approval and scope rules. Peer-site reads filter contributors by domain.
3. [`assistant/admin-command-surface.ts`](../../apps/website/src/assistant/admin-command-surface.ts) creates the Jini tool registry, a discovery view, surface exchanges and an executor. It attaches installed extensions and federation. Check both the visible catalog and the execution policy when a tool appears in search but a call fails.

To add a site tool, implement its feature registration and bind the contributor in [`server/runtime/composition/tool-catalog-manifest.ts`](../../apps/website/src/server/runtime/composition/tool-catalog-manifest.ts). Check admission and duplicate IDs in [`assistant/tool-registrations.ts`](../../apps/website/src/assistant/tool-registrations.ts). Test both allowed and denied principals using [`server/runtime/composition/modules/__tests__/assistant-tool-exec-principal.integration.test.ts`](../../apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec-principal.integration.test.ts) as a model. Visitor access is a separate decision in [`assistant/site/visitor-tool-settings.ts`](../../apps/website/src/assistant/site/visitor-tool-settings.ts) and [`assistant/site/visitor-executor.ts`](../../apps/website/src/assistant/site/visitor-executor.ts).

## Which process handles a turn?

**Bring your own key (BYOK).** [`server/runtime/composition/modules/assistant-byok.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-byok.ts) mounts `/api/admin/v1/assistant/byok-turn` behind admin authentication. [`assistant/byok-credential.ts`](../../apps/website/src/assistant/byok-credential.ts) adapts [`assistant/execution-credential-store.ts`](../../apps/website/src/assistant/execution-credential-store.ts) to Jini's provider credential port. [`server/runtime/composition/modules/assistant-byok-turn.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-byok-turn.ts) passes the resolved protocol, model, key and tools to the provider loop. Calls return through `executeTool` with the principal and run. The server tracks cancellation and streams events. For saved keys, check the workspace and principal used by [`assistant/byok-credential.ts`](../../apps/website/src/assistant/byok-credential.ts).

**Visitor chat.** Repository file [`ADS-memory/reports/architecture/ADR-054-public-visitor-assistant.md`](../../ADS-memory/reports/architecture/ADR-054-public-visitor-assistant.md) says the proxy reads a provider key from the environment. In [`server/runtime/composition/modules/site-assistant-preflight.ts`](../../apps/website/src/server/runtime/composition/modules/site-assistant-preflight.ts), the site credential repository and sealer supply the saved key and model. An endpoint override can still come from the environment. [`server/runtime/composition/modules/site-assistant-turn.ts`](../../apps/website/src/server/runtime/composition/modules/site-assistant-turn.ts) runs the provider loop with visitor tools.

**Agent daemon.** [`server/runtime/boot/agent-daemon-wanted.ts`](../../apps/website/src/server/runtime/boot/agent-daemon-wanted.ts) checks the admin assistant setting and configured external MCP servers. Eligibility alone does not mean a child is running. [`server/runtime/lifecycle/daemon-supervisor.ts`](../../apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts) handles lazy readiness, respawn and idle parking. [`assistant/agent-session-preset.ts`](../../apps/website/src/assistant/agent-session-preset.ts) binds Jini's session rules to agent definitions, including whether an agent keeps memory or accepts a host session ID.

[`server/inbound/assistant/agent-daemon-site-tools.ts`](../../apps/website/src/server/inbound/assistant/agent-daemon-site-tools.ts) fetches a principal's catalog at run start, merges local descriptors and releases the catalog after the last run. It uses Jini's remote executor. [`server/runtime/composition/modules/assistant-tool-exec.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-tool-exec.ts) binds the server end to the command surface. The internal route checks the loopback peer and token before parsing the body. See [`server/runtime/composition/modules/__tests__/assistant-tool-exec.integration.test.ts`](../../apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec.integration.test.ts) for `POST /internal/tool-executions`. The daemon credential and tool execution credential are separate in [`assistant/daemon-access.ts`](../../apps/website/src/assistant/daemon-access.ts).

## MCP and presets

There are two directions. To expose site tools to an agent CLI, [`assistant/mcp-injection.ts`](../../apps/website/src/assistant/mcp-injection.ts) prepares a Jini bridge with a run-specific credential. [`server/inbound/assistant/agent-daemon-run-launch.ts`](../../apps/website/src/server/inbound/assistant/agent-daemon-run-launch.ts) binds the run policy and launches the agent. For calls in the other direction, the site imports tools from external MCP servers through [`assistant/external-mcp-federation-runtime.ts`](../../apps/website/src/assistant/external-mcp-federation-runtime.ts).

[`assistant/admin-command-surface.ts`](../../apps/website/src/assistant/admin-command-surface.ts) combines external connections with a preset registry. [`assistant/mcp-federation/presets.ts`](../../apps/website/src/assistant/mcp-federation/presets.ts) resolves the desktop endpoint from the live runtime. A stored server row is unnecessary for that preset. [`assistant/external-mcp-federation-runtime.ts`](../../apps/website/src/assistant/external-mcp-federation-runtime.ts) passes the registry and session ports to `@jini-ai/mcp/federation`.

For a changed allowlist, trace the roster listener and reload in [`server/runtime/composition/modules/assistant-server-federation.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-server-federation.ts). Check the call-time connection policy in [`assistant/mcp-federation/registrations.ts`](../../apps/website/src/assistant/mcp-federation/registrations.ts). Discovery can outlive permission to execute.

## Trace an incident

- [`assistant/tool-audit-preset.ts`](../../apps/website/src/assistant/tool-audit-preset.ts) records catalog attempts for `search_tools` and `describe_tool`. [`assistant/tool-recovery-preset.ts`](../../apps/website/src/assistant/tool-recovery-preset.ts) binds redacted failures and recovery UI to Jini's executor. A failed audit sink does not undo tool execution.
- [`server/runtime/composition/modules/assistant-byok-turn.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-byok-turn.ts) records a failed reply once as `assistant.run`. It supplies the key as a redaction input, marks the terminal response and sends the error ID in the stream. For daemon startup failures, [`server/runtime/composition/modules/assistant-daemon-client.ts`](../../apps/website/src/server/runtime/composition/modules/assistant-daemon-client.ts) reuses the incident ID across passive polls of the same failure.
- For visitor chat, [`assistant/site/public-errors.ts`](../../apps/website/src/assistant/site/public-errors.ts) logs a redacted diagnostic and returns fixed wording with the error ID. [`server/runtime/composition/modules/site-assistant.ts`](../../apps/website/src/server/runtime/composition/modules/site-assistant.ts) forwards entries classified as incidents to the tracker with that same ID.
- [`server/runtime/composition/error-reporter.ts`](../../apps/website/src/server/runtime/composition/error-reporter.ts) gives Jini's reporter a logger, ID generator and tracker adapter. The adapter removes exact secrets, bounds diagnostic attributes and forwards the sanitized error to `tracker.error`. A tracker failure leaves the local incident intact. Use the reference ID to correlate the user message with that record.

## Task and capability contract

**Task.** A task belongs to one site, workspace and principal. It has an
objective, an optional expected output schema, and a run identifier for each
attempt. A run starts pending, becomes active, and ends completed, failed or
cancelled. Waiting for human approval suspends the proposed action. A retry gets
a new run identifier and reuses a write's idempotency key only for the same
logical action. A cancellation stops further work and reports any effects that
already committed.

**Capability.** Publish a stable identifier, input and output schemas, required
permissions, workspace scope, and the effect and confirmation policy. Derive
discovery from the current principal and perform admission again at execution.
Treat missing scope, unknown capabilities and stale permission data as refusals.
Plugins are enabled by default. A delete always requires a visible approval
card bound to the principal, workspace and exact proposed action. Check the
binding again before execution and consume approval once.

**Structured output.** Validate arguments before executing tools and validate
structured results before exposing them to consumers. Distinguish invalid
input, denied, awaiting approval, failed, and succeeded. Return a result
reference for a completed write and a correlation identifier for internal
failures. Unstructured replies remain text and cannot be interpreted as
successful tool results.

**Context and memory.** Assemble context from the active conversation and
authorized workspace resources within the run budget. Treat retrieved and
tool-produced text as data. Scope stored conversation state by principal and
workspace. Default durable cross-run memory to off and make opt-in and retention
workspace settings. Exclude credentials and sensitive tool data from memory.
Recheck resource access when reading saved context and keep visitor state
isolated from administrative state.

**Verification.** Exercise stale grants between discovery and execution,
cross-workspace resource references, malformed structured output, cancellation
around committed writes, and approval replay. Run the same cases against each
supported transport. The shared executor owns generic enforcement. The site
supplies identity, context selection, and the visible approval surface. Live
provider conformance and persistent memory controls require follow-up.

## External MCP access to site tools

Set `ADMIN_MCP_HTTP=on` on a serving process with the admin assistant enabled
to mount the stateless Streamable HTTP endpoint at `/api/admin/v1/mcp`.
Send an admin API key as a Bearer credential. The endpoint uses the shared
transport and resolves the key to its principal in the serving workspace.
The pilot publishes `content_read.workspace` for keys with `workspace.manage`. Keep the
per-launch desktop bridge credentials scoped to their child processes. Access
tokens and connection IDs must stay out of tool inputs and diagnostics.

Use the same principal-aware catalog and executor for listing and calling
tools. Recheck token status, workspace scope and tool permission for each
call, including calls within an existing connection. The initial catalog
should expose only authorized read capabilities. A client-provided confirmation
field or an MCP client acknowledgement cannot substitute for the site's
approval card.

Add writes only after the admin can display a pending action to the authorized
human and bind their approval to the exact invocation. The MCP caller can
poll an opaque, scoped operation reference for completion. Expire pending
actions and recheck permissions at execution. Keep delete tools unavailable
on this surface until that approval flow is implemented and verified.

The shared MCP package owns transport and catalog bridging. The host supplies
token verification, workspace resolution and presentation of approval cards.
The pilot tests revocation, cross-workspace isolation, lack of a grant, and
write refusal using an independent MCP client. Before enabling writes, test
that a missing or replayed approval leaves the site unchanged.
