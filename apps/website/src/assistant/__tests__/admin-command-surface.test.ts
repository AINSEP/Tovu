import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";
import { createReporterRouteInternalError } from "@jini-ai/http-kit";
import { delegatedToolErrorDisclosure } from "../tool-recovery-preset.js";
import { META_TOOLS, scriptedCall } from "@jini-ai/mcp";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { getEffective, InMemorySettingsRepo } from "@jini-ai/core/settings";
import { createContributionRegistry, createToolRegistrationScope } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import test from "node:test";

import type { SurfaceEmitter, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { createNoopObservabilityPort, type OperationTrackingInput, type OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";

import { SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { createDaemonSiteTools } from "#src/server/inbound/assistant/agent-daemon-site-tools";
import { createAdminCommandSurface, type AdminCommandSurfaceDeps } from "../admin-command-surface.js";
import type { ToolResultContentBlock } from "@jini-ai/core/contracts/tool-result-block";
import { TOOL_FAILURE_RECOVERY_TOOL_ID } from "../tool-recovery-preset.js";
import { constrainPrincipalToReadOnlyTools } from "../read-only-tool-constraint.js";
import { TOOL_ERROR_ID_PATTERN } from "../tool-recovery-preset.js";

import { installFirstPartyToolContributors } from "../../server/runtime/composition/tool-catalog-manifest.js";
import { issueToolFailureDiagnostic } from "@jini-ai/daemon/tool-recovery";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { EgressRefusedError } from "@jini-ai/platform/http/guarded";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import { InMemoryMcpSession } from "@jini-ai/mcp/federation/testing";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import type { ExternalMcpOAuthService } from "@jini-ai/integrations/api-connections/hosted-mcp";
import type { ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import { withExtensionApprovalPolicy } from "../assistant-tool-approval-policy.js";

/** Jini's one refusal for an unknown, removed, hidden or not-yet-admitted command: it names no
 *  other command and points the model at search_tools (@jini-ai/mcp command-scope). */
const COMMAND_NOT_FOUND = /^Command not found\. Use search_tools to find a registered command\.$/;

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

// `surface()` below calls `createAdminCommandSurface` directly (not through `createAssistantByokModule`,
// which installs first-party contributors itself) — so this file must, or the `comments`/
// `newsletter` tools would be silently absent from the catalog it searches. See
// `tool-contribution-registry.ts`'s header. (`post`, this file's own "search 'post'" test's subject,
// is unaffected either way — it stayed on the static `DOMAIN_SLICES` seam; see
// `features/post/tool-registrations.ts`'s trailing comment for why.)
contributions.contributors.clear({});
installFirstPartyToolContributors({ contributions });

const PRINCIPAL = { id: "principal-meta-tool" };
const RUN = { id: "run-meta-tool" };

/** Wide enough to BUILD every domain's registrations; no handler is invoked by these tests. Mirrors
 *  `tool-registrations.contracts.test.ts`'s own `fakeRouteDeps`. Typed `AdminCommandSurfaceDeps` (not
 *  `RouteDeps`) because that is what `createAdminCommandSurface` actually declares it needs as of the
 *  double-cast removal — see that function's own doc. */
function fakeRouteDeps(): AdminCommandSurfaceDeps {
  const deps = testSiteLayoutContext({
    workspaceId: "ws-meta-tool",
    settingsRepo: new InMemorySettingsRepo(),
    settingsUiTabsReady: Promise.resolve(),
    getEffective,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-08-05T00:00:00.000Z" },
    idGen: { newId: () => "id-1" },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    contentTypeRepo: {
      save: async () => {},
      appendRevision: async () => {},
      findByKey: async () => null,
      listByWorkspace: async () => [],
      transaction: async <T>(fn: () => Promise<T>) => fn(),
    },
    contentTypeIndexProvisioner: {
      provisionIndexesForNewContentType: async () => {},
      applyFieldIndexTransitions: async () => {},
      tearDownAllIndexesForContentType: async () => {},
    },
    outbox: { enqueue: async () => {} },
    // Catalog construction binds the SEO host port; these cases never execute SEO.
    seoDeps: { dispatch: async () => { throw new Error("SEO is outside this fixture"); } },
  });
  return deps as unknown as AdminCommandSurfaceDeps;
}

// `installExtensions: false` — `fakeRouteDeps()` above is a bare `AssistantToolRegistryDeps` unit-test
// double with no `discoverPlugins`/`postRepo`/`pluginActivationRepo`; the installed-extension-tools
// pass is fail-open regardless (`installed-extension-tools.ts`), so omitting this would still pass
// every test here, just with a swallowed `console.warn` and a real (empty) disk read on every call.
function surface() {
  return createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { installExtensions: false }), contributions });
}

function searchHits(result: Parameters<typeof textOf>[0]): { id: string; description: string }[] {
  return JSON.parse(textOf(result).split("\n", 1)[0]!);
}

function forCaller(s: ReturnType<typeof surface>, principal = PRINCIPAL) {
  return { executeTool: (request: ReturnType<typeof call>, options?: Parameters<typeof s.executeTool>[1]) =>
    s.executeTool({ principal, run: RUN, call: request }, options) };
}

function call(name: string, input: unknown) {
  return { name, input };
}

/** Every meta-tool result these tests read is plain text; image blocks only come from a tool's own
 *  image output (`byok-image-tool-results.test.ts`), so a block array here is itself a failure. */
function textOf(result: { readonly content: string | readonly ToolResultContentBlock[] }): string {
  if (typeof result.content !== "string") assert.fail(`expected a text tool result, got ${JSON.stringify(result.content)}`);
  return result.content;
}

test("a new site tool exposes the caller-safe outbound refusal as a typed error", async () => {
  const toolId = "fixture_outbound";
  const reason = "The site's outbound policy refused this address.";
  const internalDetail = "Private transport detail";
  const registration = fakeAllowedRegistration(toolId, async () => {
    throw new EgressRefusedError({ message: internalDetail }, { callerSafeMessage: reason });
  }, { type: "object", properties: {} });
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    installExtensions: false, contributions, hostRegistrations: () => [registration],
  });
  const result = await s.executor.execute({ toolId, input: {}, principal: PRINCIPAL, run: RUN });
  assert.equal(result.errorKind, "validation");
  assert.ok(result.error?.includes(reason), "The tool result includes the specific refusal reason");
  assert.equal(result.error?.includes(internalDetail), false);

  const reply = await forCaller(s).executeTool(call(META_TOOLS.execute, { toolId, input: {} }));
  assert.equal(reply.isError, true);
  assert.ok(textOf(reply).includes(reason), "The reply preserves the specific refusal reason");
  assert.equal(textOf(reply).includes(internalDetail), false);
});

test("installed and refreshed tools expose only the caller-safe outbound refusal", async () => {
  const reason = "The site's outbound policy refused this address.";
  const internalDetail = "Private transport detail";
  const registration = (id: string) => withExtensionApprovalPolicy({
    registration: fakeAllowedRegistration(id, async () => {
      throw new EgressRefusedError({ message: internalDetail }, { callerSafeMessage: reason });
    }, { type: "object", properties: {} }),
    family: "installed-guidance",
  });
  const installed = "fixture_installed_outbound";
  const refreshed = "fixture_refreshed_outbound";
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    contributions,
    registerInstalledExtensions: async ({ registry }) => {
      registry.register(registration(installed));
      assert.ok(registry.replaceAgentPluginRegistrations, "The registry exposes agent plugin replacement");
      registry.replaceAgentPluginRegistrations({ registrations: [registration(refreshed)] });
    },
  });
  await s.ready;

  for (const toolId of [installed, refreshed]) {
    const result = await s.executor.execute({ toolId, input: {}, principal: PRINCIPAL, run: RUN });
    assert.equal(result.errorKind, "validation", toolId);
    assert.ok(result.error?.includes(reason), toolId);
    assert.equal(result.error?.includes(internalDetail), false, toolId);
  }
});

test("a supplemental collision keeps the original gateway handler and admits the next sibling", async t => {
  const reporter = testToolReporter();
  const record = t.mock.method(reporter, "record");
  const calls: string[] = [];
  const probe = (id: string, label: string) => fakeAllowedRegistration(id, async () => {
    calls.push(label);
    return { label };
  }, { type: "object", properties: {} });
  const shared = "fixture_original";
  const sibling = "fixture_sibling";
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter }, {
    installExtensions: false, contributions,
    hostRegistrations: () => [probe(shared, "original"), probe(shared, "duplicate"), probe(sibling, "healthy")],
  });
  assert.equal(record.mock.callCount(), 1);
  const [incident] = record.mock.calls[0]!.arguments;
  assert.equal(incident.step, "Duplicate command");
  assert.match(String(incident.error), /fixture_original.*supplemental/);
  const caller = forCaller(s);
  const hits = searchHits(await caller.executeTool(call(META_TOOLS.search, { query: sibling })));
  assert.ok(hits.some(hit => hit.id === sibling));
  for (const toolId of [shared, sibling]) {
    const result = await caller.executeTool(call(META_TOOLS.execute, { toolId, input: {} }));
    assert.notEqual(result.isError, true, textOf(result));
  }
  assert.deepEqual(calls, ["original", "healthy"]);
});

test("search_tools finds a real tool in the real catalog, and every hit it returns is one describe_tool can then resolve", async () => {
  const s = surface();
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "workspace" }) });

  assert.notEqual(result.isError, true);
  const hits = searchHits(result);
  assert.ok(hits.length > 0, "expected at least one hit for 'workspace'");

  // The non-drift property `buildToolCatalogQuery` exists for: search is seeded from the same
  // registry the executor resolves against, so a discoverable id is always a describable one.
  for (const hit of hits) {
    const described = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: hit.id }) });
    assert.notEqual(described.isError, true, `describe_tool could not resolve the id search_tools returned: ${hit.id}`);
  }
});

// Search hits show the tool's authored one-line purpose (Jini toolSearchHitText); the full
// description describe_tool returns still carries Tovu's own guidance for the action.
const TRASH_LIST_PURPOSE = "List recently deleted items you can restore from the Trash.";
// Tovu authors render_ui's purpose: Jini's generic one says "in the current conversation", wrong on a canvas screen.
const RENDER_UI_PURPOSE = "Draw, show, or chart in the admin using an interactive surface.";
const CREDENTIAL_SAVE_PURPOSE = "Save an API key, token or password, or rotate a workspace credential, through a secure human form.";
for (const [query, id, purpose, guidance] of [
  ["deleted pages", "trash_list_items", TRASH_LIST_PURPOSE, 'List items already in Trash, using entityTypes: ["post"] or omitting entityTypes to find deleted pages.'],
  ["draw", "assistant_render_ui", RENDER_UI_PURPOSE, "on the open screen's canvas when it has one"],
  ["chart", "assistant_render_ui", RENDER_UI_PURPOSE, "on the open screen's canvas when it has one"],
  ["save credential", "credential_save", CREDENTIAL_SAVE_PURPOSE, "Open a secure card to save a missing credential or rotate a named credential on request."],
  ["rotate credential", "credential_save", CREDENTIAL_SAVE_PURPOSE, "Open a secure card to save a missing credential or rotate a named credential on request."],
] as const) {
  test(`search_tools previews the action for "${query}" and describe_tool resolves the hit`, async () => {
    const caller = forCaller(surface());
    const found = await caller.executeTool(call("search_tools", { query }));
    assert.notEqual(found.isError, true);
    const hit = searchHits(found).find(item => item.id === id);
    assert.ok(hit, `missing ${id} for ${query}`);
    assert.equal(hit.description, purpose);
    const described = await caller.executeTool(call("describe_tool", { id: hit.id }));
    assert.notEqual(described.isError, true);
    const { description } = JSON.parse(textOf(described)) as { description: string };
    assert.ok(description.includes(guidance), description);
  });
}

// Retrieval percentages depend on the current catalog/keywords and belong in measured eval reports.
// Prompt text should describe what to do on a miss. Pin the essential retry guidance instead of
// an entire paragraph, so wording changes do not obscure the contract being tested.
test("a catalog miss tells the model it found no match", async () => {
  const result = await surface().executeTool({ principal: PRINCIPAL, run: RUN, call: call(META_TOOLS.search, { query: "zzzzqqqwwwnothingmatchesthis" }) });
  assert.notEqual(result.isError, true);
  assert.deepEqual(searchHits(result), []);
  assert.equal(result.structuredContent?.matched, false);
});

function wireSchema(schema: unknown): unknown {
  return schema === undefined ? undefined : JSON.parse(JSON.stringify(schema));
}

// 2026-10-08: only the Claude Code CLI had its own WebFetch; BYOK reaches `web_fetch_page` through these
// four meta-tools. The execute leg uses a loopback IP literal, so the PRODUCTION guarded client the
// manifest wires refuses it with no DNS lookup and no socket.
test("BYOK can find, describe and run web_fetch_page, and the wired client refuses a private address", async () => {
  const s = surface();
  const found = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "fetch a web page" }) });
  const hits = searchHits(found);
  assert.ok(hits.some(hit => hit.id === "web_fetch_page"), `expected web_fetch_page; got ${hits.map(hit => hit.id).join(", ")}`);
  const described = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "web_fetch_page" }) });
  assert.deepEqual(JSON.parse(textOf(described)).inputSchema, wireSchema(s.registry.list({}).find(tool => tool.id === "web_fetch_page")?.inputSchema));
  const refused = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "web_fetch_page", input: { url: "http://127.0.0.1/admin" } }) });
  assert.equal(refused.isError, true);
  assert.equal(textOf(refused), "failed: web_fetch_page: egress to '[redacted]' rejected: resolved address is loopback. Only public internet pages can be fetched.");
  assert.ok(!JSON.stringify(refused).includes("127.0.0.1"), "the entire delegated reply must use the formatted address");
});

test("describe_tool returns a real tool's input schema, and refuses an unknown id with a next step", async () => {
  const s = surface();
  const found = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "content_read.workspace" }) });
  assert.notEqual(found.isError, true);
  assert.match(textOf(found), /content_read\.workspace/);
  const registered = s.registry.list({}).find((tool) => tool.id === "content_read.workspace");
  assert.ok(registered?.inputSchema);
  assert.deepEqual(JSON.parse(textOf(found)).inputSchema, wireSchema(registered.inputSchema));

  const missing = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "content_read.workspace_but_invented" }) });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), COMMAND_NOT_FOUND);
});

test("execute_delegated_tool with a HALLUCINATED tool id returns a recoverable error — it does not throw and kill the turn", async () => {
  const s = surface();
  // `ToolExecutor.execute` throws `unknown tool "..."` here. Unhandled, that propagates out of
  // `executeTool`, out of the provider adapter's loop, and aborts the SSE stream mid-turn.
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "definitely_not_a_real_tool", input: {} }) });
  assert.equal(result.isError, true);
  assert.match(textOf(result), COMMAND_NOT_FOUND);
});

// Every Tovu tool registration's OWN handler is the sole authorization evaluator — the
// ToolRegistration's `ToolPolicy` (what `ToolExecutor`'s own internal `authorize()` step consults)
// is always a pass-through 'allow' (see mcp-federation.registrations.test.ts's identical finding
// for federated tools; the same is true of every first-party domain's registrations). So a denied
// `deps.authorize()` never produces `ToolExecutor`'s own `status: 'denied'` here — the handler
// throws `ForbiddenError` itself, mid-execution, which `ToolExecutor` catches the same way it
// catches any other handler exception: `status: 'failed'`, carrying the thrown message verbatim.
// This closes `mapToolExecutionResult`'s `case "failed"` for real — it does
// NOT and cannot close `case "denied"` through this call path; see this file's own test-certification
// notes / the coverage report for that one.
test("execute_delegated_tool maps a real tool's own thrown ForbiddenError (from ITS internal authorize check, not ToolPolicy) to a readable 'failed' error, not an uncaught throw", async () => {
  const deniedDeps = { ...fakeRouteDeps(), authorize: async () => ({ allowed: false, reason: "no grant" }) };
  const s = createAdminCommandSurface(Object.assign(deniedDeps, { reporter: testToolReporter() }), { ...( { installExtensions: false }), contributions });
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "content_read.workspace", input: {} }) });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /not authorized/);
});

test("a tool refusing for a missing permission says which one on the daemon's executor, not an internal fault", async () => {
  const deniedDeps = { ...fakeRouteDeps(), authorize: async () => ({ allowed: false, reason: "no grant" }) };
  const s = createAdminCommandSurface(Object.assign(deniedDeps, { reporter: testToolReporter() }), { installExtensions: false, contributions });
  const result = await s.executor.execute({ principal: PRINCIPAL, run: RUN, toolId: "content_read.site", input: {} });
  assert.equal(result.status, "failed");
  assert.match(String(result.error), /TOOL_FORBIDDEN: .*is not authorized for '[\w.:-]+' \(no grant\)/);
});

test("execute_delegated_tool maps an already-aborted signal to a readable 'cancelled' error", async () => {
  const controller = new AbortController();
  controller.abort();
  const s = surface();
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "content_read.workspace", input: {} }) }, { signal: controller.signal });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /was cancelled/);
});

test("a command ID cannot be invoked as a model tool name", async () => {
  // The most likely model mistake by far: it saw `content_read.workspace` in a search hit and called it
  // directly, because the meta-set is the only thing it was actually offered.
  const result = await surface().executeTool({ principal: PRINCIPAL, run: RUN, call: call("content_read.workspace", {}) });
  assert.equal(result.isError, true);
});

// ---------------------------------------------------------------------------
// READ-ONLY PARITY (2026-09-06): `read-only-tool-constraint.composition.test.ts` proves the daemon's
// `createAssistantToolExecutor` stack refuses a read-only-constrained principal's write dispatch —
// but that stack is composed ONCE, in `tool-executor-stack.ts`, and this file's own `surface()` used
// to hand-assemble a SECOND, independent composition that never wrapped `withReadOnlyToolConstraint`
// at all. Nothing sets the wire-level `requireReadOnly` flag for BYOK today (see
// `assistant-byok.ts`'s `resolveTurnInputsOrRespond`, which always builds a plain, unconstrained
// `{id: authed.id}` principal) — so this was not a live exploit, but the very gap the daemon's own
// `1bb6fa67` fix was written to close as a CLASS, not an instance, of defect. The two tests below
// assert the missing half of that parity directly against `executeTool`, the real BYOK dispatch
// path, using a locally-registered fake tool rather than a real domain's classification so the
// assertion does not depend on any other domain's own risk wiring.
// ---------------------------------------------------------------------------

test("READ-ONLY PARITY: a read-only-constrained principal cannot see or dispatch a write tool — the handler must never run", async () => {
  const s = surface();
  let writeCalls = 0;
  s.registry.register({
    descriptor: { id: "fake_write_tool_readonly_probe", description: "Conformance visibility probe", readOnly: false, inputSchema: { type: "object" } },
    policy: { authorize: () => "allow" },
    handler: async () => {
      writeCalls += 1;
      return { wrote: true };
    },
  });

  const readOnlyPrincipal = constrainPrincipalToReadOnlyTools(PRINCIPAL);
  // First prove the same live registration is advertised to an unrestricted caller.
  const ordinary = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "fake_write_tool_readonly_probe" }) });
  assert.notEqual(ordinary.isError, true);
  const hidden = await s.executeTool({ principal: readOnlyPrincipal, run: RUN, call: call("describe_tool", { id: "fake_write_tool_readonly_probe" }) });
  assert.equal(hidden.isError, true);
  const searched = await s.executeTool({ principal: readOnlyPrincipal, run: RUN, call: call("search_tools", { query: "Conformance visibility probe", limit: 25 }) });
  assert.notEqual(searched.isError, true);
  const hits = searchHits(searched);
  assert.equal(hits.some(hit => hit.id === "fake_write_tool_readonly_probe"), false);
  const result = await s.executeTool({ principal: readOnlyPrincipal, run: RUN, call: call("execute_delegated_tool", { toolId: "fake_write_tool_readonly_probe", input: {} }) });

  // `mapToolExecutionResult`'s `case "denied"` collapses every denial reason (ToolPolicy or this
  // gate) into one generic client-facing string rather than echoing `ToolExecutionResult.error` — a
  // pre-existing, deliberate choice unrelated to this fix, so this asserts the status this dispatch
  // maps to `isError` from (`denied`), not the daemon path's own literal refusal text.
  assert.equal(result.isError, true, "BYOK's dispatch must refuse a write tool for a read-only-constrained principal, same as the daemon stack");
  assert.match(textOf(result), COMMAND_NOT_FOUND);
  assert.equal(writeCalls, 0, "the gate must refuse BEFORE the handler runs, not merely report failure after a real write");
});

test("READ-ONLY PARITY: the identical dispatch from an UNCONSTRAINED principal is unaffected — byte-identical to before this gate existed", async () => {
  const s = surface();
  let writeCalls = 0;
  s.registry.register({
    descriptor: { id: "fake_write_tool_unconstrained_probe", readOnly: false, inputSchema: { type: "object" } },
    policy: { authorize: () => "allow" },
    handler: async () => {
      writeCalls += 1;
      return { wrote: true };
    },
  });

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "fake_write_tool_unconstrained_probe", input: {} }) });

  assert.notEqual(result.isError, true, "an ordinary, unconstrained BYOK call must be completely untouched by the new gate");
  assert.equal(writeCalls, 1);
});

/**
 * INCIDENT FIX (2026-09-01): `search_tools`/`describe_tool` never reached `ToolExecutor`, so
 * `withToolAttemptAudit` never recorded them — an agent's `search_tools` miss on
 * `custom_credential_verify` left no query, limit, or hit-id trail to diagnose after the fact. Unlike
 * the Local CLI path (`tool-catalog-audit.test.ts`'s `withToolCatalogAudit`, which has no real
 * per-call identity to record), `executeTool` already has the real `principal`/`run` for every
 * call — these tests assert that real identity, not a placeholder, lands in the row.
 */
test("INCIDENT FIX: a search_tools call through executeTool is recorded with the caller's real principal/run and the query length, limit, and ranked hit ids — never the raw query text", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" }, installExtensions: false }), contributions });

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "workspace", limit: 5 }) });
  const hits = searchHits(result);

  assert.equal(sink.events.length, 1);
  const [event] = sink.events;
  assert.equal(event.toolId, "search_tools");
  assert.equal(event.workspaceId, "ws-meta-tool");
  assert.equal(event.runId, RUN.id);
  assert.equal(event.principalId, PRINCIPAL.id);
  // `query` itself must never land in the durable detail (`tool-catalog-audit.ts`'s
  // `searchToolsAuditDetail` redaction, 80145322) — `queryLength` is its value-free stand-in.
  // `deepEqual` against this exact key set fails if a raw `query` field is ever reintroduced
  // alongside `queryLength`, so no separate substring check is needed (and one would be unsound
  // here anyway: several ranked hit ids, e.g. "content_read.workspace", legitimately contain "workspace").
  assert.deepEqual(JSON.parse(String(event.detail)), { queryLength: "workspace".length, limit: 5, resultIds: hits.map((h) => h.id), resultCount: hits.length });
});

test("a describe_tool call through executeTool is recorded with the requested id and whether it resolved", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" }, installExtensions: false }), contributions });

  await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "content_read.workspace" }) });
  await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("describe_tool", { id: "content_read.workspace_but_invented" }) });

  assert.equal(sink.events.length, 2);
  assert.deepEqual(JSON.parse(String(sink.events[0].detail)), { id: "content_read.workspace", found: true });
  assert.deepEqual(JSON.parse(String(sink.events[1].detail)), { id: "content_read.workspace_but_invented", found: false });
});

test("without a toolAttemptAudit option, search_tools/describe_tool behave exactly as before and log nothing", async () => {
  const s = surface(); // no toolAttemptAudit — the default this file's other tests already exercise
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "workspace" }) });
  assert.notEqual(result.isError, true, "omitting the audit option must not change ordinary behavior");
});

/**
 * INCIDENT FIX (2026-09-02): the fix above (2026-09-01) covers `search_tools`/`describe_tool` only —
 * The executor that `execute_delegated_tool` calls was built bare (`createToolExecutor({ registry })`, no
 * `withToolAttemptAudit`), so every REAL tool a BYOK-mode model ran — `custom_credential_list`,
 * `custom_credential_verify`, `custom_credential_set_token`, all of them — left no durable trail at
 * all, while the search that found them logged fine. Live-reproduced against the admin chat
 * (Google Gemini / BYOK): the assistant genuinely listed and verified two saved credentials, but
 * `agent_tool_attempts` held only the `search_tools`/`describe_tool` rows for that run, nothing for
 * either credential call. `withToolAttemptAudit` (`tool-executor-audit.ts`) is the exact mechanism
 * `agent-daemon-server.ts` already wraps its own executor with for this reason; this closes the
 * matching gap on the BYOK composition site.
 */
test("INCIDENT FIX: an execute_delegated_tool call through executeTool is durably recorded — not just the search that found it", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" }, installExtensions: false }), contributions });

  const unknownId = "definitely_not_a_real_tool";
  const refused = await forCaller(s).executeTool(call(META_TOOLS.execute, { toolId: `  ${unknownId}  `, input: {} }));
  assert.equal(refused.isError, true);
  assert.equal(sink.events.length, 1, "unknown commands are audited even though the executor is not called");
  const [unknown] = sink.events;
  assert.equal(unknown.toolId, unknownId);
  assert.equal(unknown.phase, "unknown-tool");
  assert.equal(unknown.workspaceId, "ws-meta-tool");
  assert.equal(unknown.runId, RUN.id);
  assert.equal(unknown.principalId, PRINCIPAL.id);
  assert.equal(unknown.executionId, null);

  const toolId = "fixture_audited_handler";
  registerOutputTool(s, toolId, "audited result");
  const result = await forCaller(s).executeTool(scriptedCall(toolId, {}));
  assert.equal(result.content, "audited result");

  assert.equal(sink.events.length, 3, "expected two more rows for the admitted call");
  const [, requested, final] = sink.events;
  assert.equal(requested.toolId, toolId);
  assert.equal(requested.phase, "requested");
  assert.equal(requested.workspaceId, "ws-meta-tool");
  assert.equal(requested.runId, RUN.id);
  assert.equal(requested.principalId, PRINCIPAL.id);
  assert.equal(final.phase, "completed");
});

test("a read-only principal's refused write is audited by both gateways", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    contributions, installExtensions: false, toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" },
  });
  const toolId = "fixture_audit_refused_write";
  s.registry.register(fakeAllowedRegistration(toolId, async () => assert.fail("a refused write must not run")));
  const caller = forCaller(s, constrainPrincipalToReadOnlyTools(PRINCIPAL));
  for (const [index, name] of [META_TOOLS.execute, META_TOOLS.executeReadonly].entries()) {
    const result = await caller.executeTool(call(name, { toolId, input: {} }));
    assert.equal(result.isError, true);
    assert.equal(sink.events.length, index + 1, "each refused write appends one row");
    const { phase, workspaceId, principalId, runId, executionId, toolId: auditedId } = sink.events[index];
    assert.deepEqual({ phase, workspaceId, principalId, runId, executionId, toolId: auditedId },
      { phase: "denied", workspaceId: "ws-meta-tool", principalId: PRINCIPAL.id, runId: RUN.id, executionId: null, toolId });
  }
});

test("a registered BYOK call settles one tool.call and the live gate suppresses the next observation", async () => {
  const started: OperationTrackingInput[] = [];
  const settled: OperationTrackingOutcome[] = [];
  let enabled = true;
  const s = createAdminCommandSurface({ ...{
    ...fakeRouteDeps(),
    observability: {
      ...createNoopObservabilityPort({}),
      trackOperation: (input) => {
        started.push(input);
        return {
          run: (work) => work(),
          end: (outcome) => { settled.push(outcome); },
        };
      },
    },
    observabilityEnabled: () => enabled,
  }, reporter: testToolReporter() }, { installExtensions: false, contributions });
  s.registry.register(fakeAllowedRegistration("probe_observed_success", async () => ({ saved: true })));
  const observed = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "probe_observed_success", input: {} }) });
  assert.deepEqual(JSON.parse(textOf(observed)), { saved: true }, "observation preserves the registered tool's return");
  assert.deepEqual(started, [{ name: "tool.call", attributes: {
    "tool.id": "probe_observed_success", "agent.run.id": RUN.id, "user.id": PRINCIPAL.id,
  } }], "one registered BYOK call starts exactly one tool.call");
  assert.deepEqual(settled, [{ outcome: "completed", failed: false }], "the observed tool.call settles exactly once");
  enabled = false;
  const unobserved = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "probe_observed_success", input: {} }) });
  assert.deepEqual(JSON.parse(textOf(unobserved)), { saved: true }, "disabling observation preserves the next tool's return");
  assert.equal(started.length, 1, "the live gate suppresses observation on the next call");
  assert.equal(settled.length, 1, "the disabled call produces no additional settled observation");
});

test("ordinary successful and throwing delegated handlers record their complete audit trail", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" }, installExtensions: false }), contributions });
  s.registry.register(fakeAllowedRegistration("probe_audit_success", async () => ({ saved: true })));
  s.registry.register(fakeAllowedRegistration("probe_audit_failure", async () => { throw new Error("probe failure"); }));
  const success = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "probe_audit_success", input: {} }) });
  const failure = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "probe_audit_failure", input: {} }) });
  assert.notEqual(success.isError, true);
  assert.deepEqual(JSON.parse(textOf(success)), { saved: true });
  assert.equal(failure.isError, true);
  assert.deepEqual(sink.events.map(({ toolId, phase, workspaceId, principalId, runId }) => ({ toolId, phase, workspaceId, principalId, runId })),
    [
      ["probe_audit_success", "requested"], ["probe_audit_success", "completed"],
      ["probe_audit_failure", "requested"], ["probe_audit_failure", "failed"],
    ].map(([toolId, phase]) => ({ toolId, phase, workspaceId: "ws-meta-tool", principalId: PRINCIPAL.id, runId: RUN.id })),
  );
});

// ---------------------------------------------------------------------------
// INCIDENT FIX (2026-09-02): the ask -> apply -> retry-once tool-failure-recovery loop
// (`tool-failure-recovery.ts`) was wired into the Local CLI path's executor
// (`agent-daemon-server.ts:448-450`) but never into this file's — `execute_delegated_tool`'s real
// executor was built bare/audit-only, so a BYOK-mode diagnostic (`{hint, remedyToolId}`, e.g. from
// `custom_credential_verify`) reached the model as a dead-end failure instead of the self-healing
// loop the Local CLI path already gets. `withToolFailureRecovery`'s own correctness (the structural
// one-cycle guard, every BAIL/SILENCE/DECLINE shape) is certified directly in
// `tool-failure-recovery.test.ts` — these tests are deliberately narrower: they exist to prove this
// file's COMPOSITION reaches that loop at all, in the right order relative to the audit decorator,
// through the real `createAdminCommandSurface`-built registry/executor rather than a fake stand-in.
//
// NOT covered here, deliberately: `search_tools`/`describe_tool`. Both bypass `executor` entirely —
// The command surface observes catalog attempts separately. Discovery never reaches
// `ToolExecutor.execute` — so `withToolFailureRecovery` structurally cannot
// apply to either. That is expected, not a gap: neither tool's output is a handler result a real
// domain tool could carry a `{hint, remedyToolId}` diagnostic on. Only `execute_delegated_tool`,
// which resolves to a real registered tool's real handler output, can ever trigger this loop.
// ---------------------------------------------------------------------------

/** A minimal, always-allow `ToolRegistration` for a fake tool this section registers directly on
 *  `surface.registry` (the real `@jini-ai/core` registry `createAdminCommandSurface` builds and exposes)
 *  — the same technique `tool-registrations.contracts.test.ts` uses to probe registry mechanics
 *  without needing a full domain deps bag. `handler` is supplied per-test. */
function fakeAllowedRegistration(id: string, handler: (ctx: ToolExecutionContext) => Promise<unknown>, inputSchema?: unknown): ToolRegistration {
  return {
    descriptor: { id, inputSchema },
    policy: { authorize: () => "allow" },
    handler,
  };
}

/** Pulls the exchange id out of an emitted mcp-ui recovery surface — mirrors
 *  `tool-failure-recovery.test.ts`'s own `exchangeIdFromSurface`, duplicated here (not imported)
 *  because that helper is private to its own test file. */
function exchangeIdFromSurface(emittedSurface: unknown): string {
  const html = (emittedSurface as { payload: { resource: UIResource } }).payload.resource.resource.text as string;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the recovery surface must carry its exchange id");
  return match[1]!;
}

const RECOVERY_REMEDY_SCHEMA = { type: "object", required: ["value"], properties: { value: { type: "string", description: "The value to fix" } } };

test("WIRING: a diagnostic-carrying execute_delegated_tool result goes through ask -> apply -> retry with NO toolAttemptAudit sink present — the un-audited composition path also works, not just the audited one", async () => {
  const s = surface(); // bare — no toolAttemptAudit — proving recovery does not depend on that option
  let originalCallCount = 0;
  let remedyInputSeen: unknown;

  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_original", async () => {
      originalCallCount += 1;
      if (originalCallCount === 1) return issueToolFailureDiagnostic({ diagnostic: { executed: false, hint: "needs a value", remedyToolId: "fake_recoverable_remedy" } }, {});
      return { fixed: true };
    }),
  );
  s.registry.register(
    fakeAllowedRegistration(
      "fake_recoverable_remedy",
      async (ctx) => {
        remedyInputSeen = ctx.input;
        return { saved: true };
      },
      RECOVERY_REMEDY_SCHEMA,
    ),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);

  const pending = s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_original", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(emitted.length, 1, "expected the recovery surface to be raised exactly once before the call settles");
  const exchangeId = exchangeIdFromSurface(emitted[0]);

  const delivered = s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { value: "the-fix" } }, { toolId: TOOL_FAILURE_RECOVERY_TOOL_ID });
  assert.deepEqual(delivered, { ok: true }, "the recovery exchange must be reachable off the SAME surfaceExchanges store this surface exposes");

  const result = await pending;
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(textOf(result)), { fixed: true }, "the final result must be the RETRY's own output, not the original diagnostic");
  assert.equal(originalCallCount, 2, "the original tool must run exactly twice: the failing call, then the retry — never more");
  assert.deepEqual(remedyInputSeen, { value: "the-fix" }, "the human's answer must reach the remedy tool's own input");
  assert.equal(s.surfaceExchanges.size(), 0, "the exchange must be closed once resolved — with no sink involved, nothing here depends on toolAttemptAudit at all");
});

test("WIRING: a successful first call is never retried and raises no recovery surface", async () => {
  const s = surface();
  let callCount = 0;
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_success", async () => {
      callCount += 1;
      return { fixed: true };
    }),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);
  const result = await s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_success", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );

  assert.deepEqual(JSON.parse(textOf(result)), { fixed: true });
  assert.equal(callCount, 1, "a call that never carries a diagnostic must run exactly once");
  assert.equal(emitted.length, 0, "no recovery surface should ever be raised for a hint-free result");
  assert.equal(s.surfaceExchanges.size(), 0, "the happy path must never open a recovery exchange at all — not just resolve one quickly");
});

test("WIRING: no second recovery cycle — a retry whose OWN result also carries a fresh hint+remedyToolId is returned as-is, not looped on again", async () => {
  const s = surface();
  let originalCallCount = 0;
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_original_double", async () => {
      originalCallCount += 1;
      if (originalCallCount === 1) return issueToolFailureDiagnostic({ diagnostic: { hint: "first problem", remedyToolId: "fake_recoverable_remedy_double" } }, {});
      // The retry's own output ALSO looks diagnostic-shaped — this must not trigger a second ask.
      return issueToolFailureDiagnostic({ diagnostic: { hint: "second problem", remedyToolId: "fake_recoverable_remedy_double" } }, {});
    }),
  );
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_remedy_double", async () => ({ saved: true }), RECOVERY_REMEDY_SCHEMA),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);
  const pending = s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_original_double", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(emitted.length, 1, "exactly one recovery surface for the FIRST diagnostic");
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { value: "fix-1" } }, { toolId: TOOL_FAILURE_RECOVERY_TOOL_ID });

  const result = await pending;
  assert.deepEqual(
    JSON.parse(textOf(result)),
    { hint: "second problem", remedyToolId: "fake_recoverable_remedy_double" },
    "the retry's own diagnostic-shaped output must reach the model untouched — no second cycle",
  );
  assert.equal(emitted.length, 1, "still exactly one surface ever — no retry storm");
  assert.equal(originalCallCount, 2, "the original tool ran exactly twice: the failing call and the one retry");
});

test("WIRING: declining the recovery surface returns the ORIGINAL failure untouched, and the remedy tool is never called", async () => {
  const s = surface();
  let originalCallCount = 0;
  let remedyCallCount = 0;
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_decline", async () => {
      originalCallCount += 1;
      return issueToolFailureDiagnostic({ diagnostic: { executed: false, status: 401, hint: "needs a value", remedyToolId: "fake_recoverable_decline_remedy" } }, {});
    }),
  );
  s.registry.register(
    fakeAllowedRegistration(
      "fake_recoverable_decline_remedy",
      async () => {
        remedyCallCount += 1;
        return { saved: true };
      },
      RECOVERY_REMEDY_SCHEMA,
    ),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);
  const pending = s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_decline", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );
  await new Promise((resolve) => setImmediate(resolve));

  const exchangeId = exchangeIdFromSurface(emitted[0]);
  s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { __dismissed: true } }, { toolId: TOOL_FAILURE_RECOVERY_TOOL_ID });

  const result = await pending;
  assert.deepEqual(
    JSON.parse(textOf(result)),
    { executed: false, status: 401, hint: "needs a value", remedyToolId: "fake_recoverable_decline_remedy" },
    "a decline must hand back the exact original diagnostic, verbatim",
  );
  assert.equal(originalCallCount, 1, "declining must never trigger a retry");
  assert.equal(remedyCallCount, 0, "declining must never call the remedy tool");
});

test("WIRING: a headless call (no emitSurface) with a diagnostic-carrying result returns it untouched instead of hanging", async () => {
  const s = surface();
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_headless", async () => issueToolFailureDiagnostic({ diagnostic: { hint: "needs a value", remedyToolId: "fake_recoverable_headless_remedy" } }, {})),
  );

  // No emitSurface passed — the synthetic/headless caller shape this loop's own doc says must never guess.
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "fake_recoverable_headless", input: {} }) });

  assert.deepEqual(JSON.parse(textOf(result)), { hint: "needs a value", remedyToolId: "fake_recoverable_headless_remedy" });
  assert.equal(s.surfaceExchanges.size(), 0, "no exchange should be left open with no channel to answer through");
});

test("WIRING: the failed retry still returns a coherent, exact error to the model — and does NOT recursively re-enter recovery", async () => {
  const s = surface();
  let originalCallCount = 0;
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_retry_fails", async () => {
      originalCallCount += 1;
      if (originalCallCount === 1) return issueToolFailureDiagnostic({ diagnostic: { hint: "needs a value", remedyToolId: "fake_recoverable_retry_fails_remedy" } }, {});
      throw new Error("still broken after the fix");
    }),
  );
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_retry_fails_remedy", async () => ({ saved: true }), RECOVERY_REMEDY_SCHEMA),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);
  const pending = s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_retry_fails", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );
  await new Promise((resolve) => setImmediate(resolve));

  const exchangeId = exchangeIdFromSurface(emitted[0]);
  s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { value: "fix-1" } }, { toolId: TOOL_FAILURE_RECOVERY_TOOL_ID });

  const result = await pending;
  assert.equal(result.isError, true);
  // 2026-09-16: an internal failure now carries a redacted-message ID prefix (`tool-failure-redaction.ts`,
  // owner decision "hide secrets only") — the retry's own message still reaches the model verbatim
  // AFTER that prefix, it is just no longer the exact first characters of `content`.
  assert.ok(textOf(result).startsWith("failed: Error ERR-"), `expected a status and ID prefix, got: ${textOf(result)}`);
  assert.ok(
    textOf(result).endsWith(": still broken after the fix"),
    "the retry's own failure message must reach the model verbatim (after the ID prefix), not be swallowed",
  );
  assert.match(textOf(result), TOOL_ERROR_ID_PATTERN, "an internal failure must carry a copyable error ID");
  // The single most important assertion in this file: a retry that ITSELF fails must never trigger a
  // second ask -> apply -> retry cycle. Proven structurally by call/surface counts, not just by the
  // final content — a recursive re-entry here would show up as a 3rd `originalCallCount` or a 2nd
  // emitted surface even though the model-facing error text above would look identical either way.
  assert.equal(originalCallCount, 2, "the original tool must run at most twice — the failing call and the ONE retry — never a third time");
  assert.equal(emitted.length, 1, "no second recovery surface may ever be raised, even though the retry itself failed");
  assert.equal(s.surfaceExchanges.size(), 0, "no exchange may be left open after the retry settles, successfully or not");
});

test("WIRING: recovery composes OUTSIDE audit — original, remedy, and retry are each their own audited attempt (2 rows apiece), none lost or duplicated", async () => {
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { toolAttemptAudit: { sink, workspaceId: "ws-recovery-audit" }, installExtensions: false }), contributions });
  let originalCallCount = 0;
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_audited", async () => {
      originalCallCount += 1;
      if (originalCallCount === 1) return issueToolFailureDiagnostic({ diagnostic: { hint: "needs a value", remedyToolId: "fake_recoverable_audited_remedy" } }, {});
      return { fixed: true };
    }),
  );
  s.registry.register(
    fakeAllowedRegistration("fake_recoverable_audited_remedy", async () => ({ saved: true }), RECOVERY_REMEDY_SCHEMA),
  );

  const emitted: unknown[] = [];
  const emitSurface: SurfaceEmitter = async (emission) => void emitted.push(emission);
  const pending = s.executeTool(
    { principal: PRINCIPAL,
    run: RUN,
    call: call("execute_delegated_tool", { toolId: "fake_recoverable_audited", input: {} }) },
    { signal: undefined,
    emitSurface: emitSurface },
  );
  await new Promise((resolve) => setImmediate(resolve));

  const exchangeId = exchangeIdFromSurface(emitted[0]);
  s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { value: "fix-1" } }, { toolId: TOOL_FAILURE_RECOVERY_TOOL_ID });
  await pending;

  // 3 real `inner.execute` calls (original, remedy, retry) x 2 audit rows each (requested + final phase).
  assert.equal(sink.events.length, 6, "expected 6 audit rows: requested+completed for each of the original call, the remedy call, and the retry");
  const toolIdSequence = sink.events.map((e) => `${e.toolId}:${e.phase}`);
  assert.deepEqual(toolIdSequence, [
    "fake_recoverable_audited:requested",
    "fake_recoverable_audited:completed",
    "fake_recoverable_audited_remedy:requested",
    "fake_recoverable_audited_remedy:completed",
    "fake_recoverable_audited:requested",
    "fake_recoverable_audited:completed",
  ]);
});

/**
 * @file S4 (BYOK federation surface) — `design-byok-external-mcp-2026-09-24.md` §2.1 item 5. Unlike
 * every test above, these three build a REAL `InMemoryExternalMcpServerRepo` row through
 * `saveExternalMcpServer` (mirrors `external-mcp-store.test.ts`'s own `makeDeps()`), because the
 * property under test is that `createAdminCommandSurface` reads the STORED roster through
 * `external-mcp-connection-source.ts`, not that a fed-in fake list round-trips.
 * `federationConnect` (this surface's own test seam, threaded to
 * `CreateFederationRuntimeParams.connect`) is what stands in for the real transport — the row's
 * `command`/`args` are never actually spawned.
 */
const FEDERATION_WORKSPACE = "ws-federation-surface";

/** One enabled `stdio` row allowlisting exactly `echo`, saved through the real store so admission
 *  goes through the real `readEnabledExternalMcpConfigs` -> `toResolvedFederatedConnections` path,
 *  not a hand-built `ResolvedFederatedConnection`. */
async function saveEchoServerRow(repo: InMemoryExternalMcpServerRepo, sealer: AesGcmSecretSealer, keyring: InMemoryKeyring, allowedToolNames = "echo", writeAllowedToolNames = ""): Promise<void> {
  await saveExternalMcpServer(
    { repo, sealer, keyring, clock: createFakeClock({ startIso: "2026-09-24T00:00:00.000Z" }) },
    {
      workspaceId: FEDERATION_WORKSPACE,
      serverId: "echo-server",
      label: "Echo",
      transport: "stdio",
      enabled: true,
      command: "npx",
      args: "-y echo-mcp-server",
      allowedToolNames,
      writeAllowedToolNames,
      principalId: "principal-federation-surface",
      env: "",
    },
  );
}

/** `fakeRouteDeps()` widened with the ONE real repo/sealer pair federation reads from — every other
 *  field stays the bare double `fakeRouteDeps()` already provides, which is enough because
 *  `attachAssistantToolExtensions`'s installed-extension half is fail-open regardless (see that
 *  function's own doc) and nothing here calls a real tool handler through it. */
function federationRouteDeps(repo: InMemoryExternalMcpServerRepo, sealer: AesGcmSecretSealer): AdminCommandSurfaceDeps {
  return {
    ...fakeRouteDeps(),
    workspaceId: FEDERATION_WORKSPACE,
    externalMcpServerRepo: repo,
    siteAssistantSecretSealer: sealer,
  } as unknown as AdminCommandSurfaceDeps;
}

test("BYOK federation: awaitFederation boots the real stored roster and resolves {settled: true}", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);

  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( {
    federationConnect: async () => new InMemoryMcpSession({ tools: [{ name: "echo", description: "echo text", inputSchema: { type: "object" } }] }),
  }), contributions });

  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
});

test("BYOK federation: after awaitFederation settles, search_tools finds the newly federated tool", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);

  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( {
    federationConnect: async () => new InMemoryMcpSession({ tools: [{ name: "echo", description: "echo text", inputSchema: { type: "object" } }] }),
  }), contributions });
  await s.awaitFederation({ timeoutMs: 1000 });

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "echo" }) });
  const hits = searchHits(result);

  assert.ok(
    hits.some((hit) => hit.id === "mcp__echo-server__echo"),
    `expected a federated hit for the echo tool; got: ${JSON.stringify(hits)}`,
  );
});

test("BYOK federation: settled admitted tools execute with remote names and arguments, while unlisted tools stay refused", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring, "echo, write_ungranted, write_granted", "write_granted");
  const remoteResult = { content: [{ type: "text", text: "remote echo result" }] };
  const session = new InMemoryMcpSession({
    tools: [
      { name: "echo", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "write_ungranted", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
      { name: "write_granted", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
      { name: "unlisted", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    ] }, {
    onCall: () => remoteResult });
  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( { federationConnect: async () => session }), contributions });
  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__echo", input: { text: "hello" } }) });
  assert.notEqual(result.isError, true);
  assert.deepEqual(session.calls, [{ name: "echo", arguments: { text: "hello" } }]);
  const parsed = JSON.parse(textOf(result));
  assert.deepEqual(parsed.federated, { connectionId: "echo-server", tool: "echo", remoteReportedError: false });
  assert.match(parsed.untrusted, /remote echo result/);
  const payload = parsed.untrusted.match(/<untrusted-data-[^>]+>\n([\s\S]*?)\n<\/untrusted-data-/)?.[1];
  assert.ok(payload);
  assert.deepEqual(JSON.parse(payload), remoteResult);
  const refused = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__unlisted", input: {} }) });
  assert.equal(refused.isError, true);
  assert.equal(session.calls.length, 1);
  // Owner commit 6eac86229 (2026-10-01, trust.ts R3 "confirm only protected actions"): an allowlisted
  // ordinary write runs with no card. Since fed-security (green-1027, ba694cc16) Jini enforces
  // "may write" per call: writeAllowedToolNames IS a gate, so an ungranted write is refused before
  // the remote call and a granted one runs. Admission (the unlisted refusal above) and authorize()
  // still decide whether it may run at all.
  const ungranted = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__write_ungranted", input: {} }) });
  assert.equal(ungranted.isError, true);
  assert.equal(session.calls.length, 1);
  const write = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__write_granted", input: {} }) });
  assert.notEqual(write.isError, true);
  assert.deepEqual(session.calls, [{ name: "echo", arguments: { text: "hello" } }, { name: "write_granted", arguments: {} }]);
});

// `settled: true`, not `false`: with no federation there is nothing still connecting, and
// `assistant-byok.ts` appends FEDERATION_STILL_CONNECTING_NOTE to the system prompt on `false` —
// a no-federation surface must not tell the model that tools are on their way.
test("BYOK federation: installExtensions: false leaves federation undefined and awaitFederation settled at once", async () => {
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { ...( { installExtensions: false }), contributions });

  assert.equal(s.federation, undefined);
  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
});


test("BYOK federation: a still-registering federated command is unavailable until admission", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);

  // Never resolves during this test — stands in for npx startup (6-13s) outlasting
  // `assistant-byok.ts`'s own bounded `FEDERATION_TURN_WAIT_MS` (here, `awaitFederation`'s 10ms).
  let releaseConnect!: (session: InMemoryMcpSession) => void;
  const connectGate = new Promise<InMemoryMcpSession>((resolve) => {
    releaseConnect = resolve;
  });

  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( {
    federationConnect: async () => connectGate,
  }), contributions });

  assert.deepEqual(await s.awaitFederation({ timeoutMs: 10 }), { settled: false }, "the boot pass must still be mid-connect for this test to exercise the right branch");
  assert.equal(s.federation?.started, false);

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__echo", input: {} }) });

  assert.equal(result.isError, true);
  assert.match(textOf(result), COMMAND_NOT_FOUND);

  // Let the background boot pass finish so it does not leave a dangling connect promise once this
  // test returns.
  releaseConnect(new InMemoryMcpSession({ tools: [{ name: "echo", description: "echo text", inputSchema: { type: "object" } }] }));
  await s.federation?.start();
});

test("BYOK federation: execute_delegated_tool for a server that was never in the roster is unavailable, even while the boot pass is still mid-connect for a DIFFERENT server", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);

  // Never resolves during this test, same as the "still-registering" test above — echo-server is
  // mid-connect throughout, but the call below names a DIFFERENT, never-configured connectionId.
  let releaseConnect!: (session: InMemoryMcpSession) => void;
  const connectGate = new Promise<InMemoryMcpSession>((resolve) => {
    releaseConnect = resolve;
  });

  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( {
    federationConnect: async () => connectGate,
  }), contributions });

  assert.deepEqual(await s.awaitFederation({ timeoutMs: 10 }), { settled: false }, "the boot pass must still be mid-connect for this test to exercise the right branch");

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__ghost-server__whatever", input: {} }) });

  assert.equal(result.isError, true);
  assert.doesNotMatch(textOf(result), /still connecting/i, "a server that was never in the roster must not be told to wait");
  assert.match(textOf(result), COMMAND_NOT_FOUND);

  releaseConnect(new InMemoryMcpSession({ tools: [{ name: "echo", description: "echo text", inputSchema: { type: "object" } }] }));
  await s.federation?.start();
});

test("BYOK federation: a failed connection is reported by federation and cannot dispatch", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);

  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { ...( {
    federationConnect: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  }), contributions });

  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
  assert.equal(s.federation?.started, true);
  assert.deepEqual(s.federation?.connectFailures(), [{ connectionId: "echo-server", reason: "connect ECONNREFUSED" }]);

  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__echo-server__echo", input: {} }) });

  assert.equal(result.isError, true);
  assert.match(textOf(result), COMMAND_NOT_FOUND);
});

test("the BYOK discovery registry hides disallowed permanent deletes from both has and list", () => {
  const s = surface();
  assert.equal(s.registry.has({ toolId: "trash_empty" }), false);
  assert.equal(s.registry.list({}).some(tool => tool.id === "trash_empty"), false);
  assert.equal(s.registry.has({ toolId: "workspace_delete" }), false);
  assert.equal(s.registry.has({ toolId: "trash_list_items" }), true);
});

test('owner discovery exposes permanent deletes with the site grant off, including credential and role deletes', async () => {
  const s = createAdminCommandSurface(Object.assign({ ...fakeRouteDeps(), ownerPrincipalId: Promise.resolve(PRINCIPAL.id) }, { reporter: testToolReporter() }), { installExtensions: false, contributions });
  for (const id of ['trash_empty', 'trash_purge_item', 'media_purge_asset', 'identity_user_delete', 'identity_role_delete', 'custom_credential_delete', 'external_mcp_delete']) {
    const described = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call('describe_tool', { id }) });
    assert.notEqual(described.isError, true, id);
    assert.match(textOf(described), new RegExp(id));
    const definition = JSON.parse(textOf(described));
    if (id !== 'trash_empty') assert.ok(definition.inputSchema.properties.items, `${id} must advertise a single-card batch`);
  }
  const search = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call('search_tools', { query: 'permanently delete media image', limit: 10 }) });
  assert.match(textOf(search), /media_purge_asset/);
});

test('an owner delete executes through the assembled BYOK guard only after the confirmation click', async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);
  const s = createAdminCommandSurface({ ...{ ...fakeRouteDeps(), workspaceId: FEDERATION_WORKSPACE,
    ownerPrincipalId: Promise.resolve(PRINCIPAL.id), externalMcpServerRepo: repo,
  }, reporter: testToolReporter() }, { installExtensions: false, contributions });
  let cards = 0;
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call('execute_delegated_tool', {
    toolId: 'external_mcp_delete', input: { serverId: 'echo-server' },
  }) }, { signal: undefined, emitSurface: async () => {
    cards++;
    assert.ok(await repo.findByServerId({ workspaceId: FEDERATION_WORKSPACE, serverId: 'echo-server' }));
    const exchangeId = s.surfaceExchanges.findTypedAnswerTarget({ principalId: PRINCIPAL.id, toolId: 'external_mcp_delete' })!;
    assert.deepEqual(s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { decision: 'confirm' } }, { toolId: 'external_mcp_delete' }), { ok: true });
  } });
  assert.notEqual(result.isError, true, textOf(result));
  assert.equal(cards, 1);
  assert.equal(await repo.findByServerId({ workspaceId: FEDERATION_WORKSPACE, serverId: 'echo-server' }), null);
});

function registerOutputTool(s: ReturnType<typeof surface>, id: string, output: unknown, extra: Partial<ToolRegistration["descriptor"]> = {}): void {
  s.registry.register({
    descriptor: { id, description: `Tool output probe ${id}`, readOnly: true, inputSchema: { type: "object" }, ...extra },
    policy: { authorize: () => "allow" },
    handler: async () => output,
  });
}

function registerArgumentProbe(s: ReturnType<typeof surface>) {
  const id = "fixture_gateway_arguments";
  s.registry.register({
    descriptor: { id, description: "Echo the normalized input", readOnly: true,
      inputSchema: { type: "object", properties: { label: { type: "string" } }, additionalProperties: false } },
    policy: { authorize: () => "allow" },
    handler: async ({ input }) => input,
  });
  return id;
}

test("the delegated gateway accepts a JSON-encoded argument object", async () => {
  const s = surface();
  const toolId = registerArgumentProbe(s);
  const result = await forCaller(s).executeTool(call(META_TOOLS.execute, { toolId, input: '{"label":"Studio"}' }));
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(textOf(result)), { label: "Studio" });
});

test("the delegated gateway returns the specific error for malformed nested input", async () => {
  const s = surface();
  const toolId = registerArgumentProbe(s);
  for (const [input, expected] of [["{", "a plain string"], [42, "number"], [[], "an array"]] as const) {
    const result = await forCaller(s).executeTool(call(META_TOOLS.executeReadonly, { toolId, input }));
    assert.deepEqual(result, { content: `'input' must be a JSON object of the tool's input fields, not ${expected}.`, isError: true });
  }
});

test("the delegated gateway normalizes omitted, null and blank input to an empty object", async () => {
  const s = surface();
  const toolId = registerArgumentProbe(s);
  for (const input of [{ toolId }, { toolId, input: null }, { toolId, input: "  " }]) {
    const result = await forCaller(s).executeTool(call(META_TOOLS.executeReadonly, input));
    assert.notEqual(result.isError, true);
    assert.deepEqual(JSON.parse(textOf(result)), {});
  }
});

test("the delegated gateway preserves plain text and image blocks", async () => {
  const s = surface();
  const image = { type: "image", mimeType: "image/png", data: "AAAA" };
  registerOutputTool(s, "fixture_plain_result", "Plain text, verbatim.\n");
  registerOutputTool(s, "fixture_image_result", { content: [image] });
  const caller = forCaller(s);
  const plain = await caller.executeTool(scriptedCall("fixture_plain_result", {}));
  const pictured = await caller.executeTool(scriptedCall("fixture_image_result", {}));
  assert.equal(plain.isError, undefined);
  assert.equal(plain.content, "Plain text, verbatim.\n");
  assert.equal(pictured.isError, undefined);
  assert.deepEqual(pictured.content, [image]);
});

test("the delegated gateway explains a missing or blank toolId", async () => {
  const caller = forCaller(surface());
  for (const input of [{}, { toolId: "" }, { toolId: "  " }]) {
    const result = await caller.executeTool(call(META_TOOLS.execute, input));
    assert.equal(result.isError, true);
    // Jini's envelope check names the field and says how to send the call instead.
    assert.match(textOf(result), /^invalid arguments for execute_delegated_tool: .*`toolId`/);
    assert.match(textOf(result), /\nSupply the command ID as `toolId` and its arguments in the nested `input` object\./);
  }
});

test("failed batches preserve both per-item evidence and image blocks", async () => {
  const s = surface();
  const image = { type: "image", mimeType: "image/png", data: "AAAA" } as const;
  registerOutputTool(s, "fixture_batch_images", {
    batch: true,
    results: [{ index: 0, ok: true, result: "found cover" }, { index: 1, ok: false, error: "missing cover" }],
    content: [image],
  });
  const result = await forCaller(s).executeTool(scriptedCall("fixture_batch_images", {}));
  assert.equal(result.isError, true);
  assert.ok(Array.isArray(result.content));
  assert.deepEqual(result.content[0], image);
  assert.match(JSON.stringify(result.content.slice(1)), /found cover/);
  assert.match(JSON.stringify(result.content.slice(1)), /missing cover/);
});

test("routine admission applies to search, describe and dispatch", async () => {
  let readyOwner = false;
  const sink = createInMemoryToolAttemptAuditSink();
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    contributions, installExtensions: false,
    toolAttemptAudit: { sink, workspaceId: "ws-meta-tool" },
    routineDiscovery: { isVisible: async ({ principalId }) => readyOwner && principalId === PRINCIPAL.id },
  });
  let runs = 0;
  for (const id of ["routine_create", "routine_list", "routine_set_enabled", "routine_delete"]) {
    s.registry.register({ descriptor: { id, description: "Quartz recurring routine" },
      policy: { authorize: () => "allow" }, handler: async () => { runs++; return "routine"; } });
  }
  const owner = forCaller(s);
  const list = call(META_TOOLS.search, { query: "Quartz recurring routine" });
  const describe = call(META_TOOLS.describe, { id: "routine_list" });
  assert.ok(searchHits(await owner.executeTool(list)).every(hit => !hit.id.startsWith("routine_")));
  assert.equal((await owner.executeTool(describe)).isError, true);
  assert.equal((await owner.executeTool(scriptedCall("routine_list", {}))).isError, true);
  assert.deepEqual(sink.events.filter(event => event.toolId === "routine_list").map(event => event.phase), ["denied"]);
  assert.equal(runs, 0);

  readyOwner = true;
  assert.equal((await forCaller(s, { id: "visitor" }).executeTool(describe)).isError, true);
  assert.equal(searchHits(await owner.executeTool(list)).filter(hit => hit.id.startsWith("routine_")).length, 4);
  assert.equal((await owner.executeTool(describe)).isError, undefined);
  assert.equal((await owner.executeTool(scriptedCall("routine_list", {}))).content, "routine");
  assert.equal(runs, 1);
});

test("a descriptor-confirmation tool parks until the turn's signal aborts, then reads as cancelled (reported, not fixed)", async () => {
  const s = surface();
  registerOutputTool(s, "branch_pin_confirm_probe", { ran: true }, { requiresConfirmation: true });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50);
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "branch_pin_confirm_probe" }) }, { signal: controller.signal });
  clearTimeout(timer);
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent?.code, "cancelled");
  assert.match(textOf(result), /^cancelled:.*branch_pin_confirm_probe/);
});

test("prepareGuidance is handed to the executor and consulted for a guidance-capable tool", async () => {
  const consulted: string[] = [];
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { installExtensions: false, contributions, prepareGuidance: async ({ tool }) => { consulted.push(tool.id); return ""; } });
  registerOutputTool(s, "branch_pin_guided_probe", { ok: true }, { metadata: { guidanceCapabilities: ["ui-design"] } });
  await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "branch_pin_guided_probe" }) });
  assert.deepEqual(consulted, ["branch_pin_guided_probe"]);
});

test("with no federation, an mcp__ id the registry does not know is reported as unavailable", async () => {
  const result = await surface().executeTool({ principal: PRINCIPAL, run: RUN, call: call("execute_delegated_tool", { toolId: "mcp__ghost__tool" }) });
  assert.equal(result.isError, true);
  assert.match(textOf(result), COMMAND_NOT_FOUND);
});

test("an installed-skills refresh that reports a change makes a tool it registered searchable on the next call", async () => {
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, registerInstalledExtensions: async ({ registry }, _optional = {}) => {
    Object.assign(registry, { refreshInstalledSkills: async () => {
      if (!s.registry.has({ toolId: "branch_pin_refreshed_skill" })) {
        s.registry.register({ descriptor: { id: "branch_pin_refreshed_skill", description: "Zyxwv refreshed skill probe", readOnly: true, inputSchema: { type: "object" } }, policy: { authorize: () => "allow" }, handler: async () => ({}) });
      }
      return true;
    } });
  } });
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "Zyxwv refreshed skill probe" }) });
  assert.equal(searchHits(result)[0]?.id, "branch_pin_refreshed_skill");
});

test("refreshing a live skill slot updates discovery without a new registration", async () => {
  let updated = false;
  let refreshRequested = false;
  const id = "fixture_live_skill";
  const s = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    contributions,
    registerInstalledExtensions: async ({ registry }) => {
      registry.register(withExtensionApprovalPolicy({
        registration: { descriptor: { id, description: "Quartz skill", readOnly: true },
          policy: { authorize: () => "allow" }, handler: async () => "loaded" },
        family: "installed-guidance",
      }));
      const list = registry.list!.bind(registry);
      Object.assign(registry, {
        list: (input: Record<string, never>) => list(input).map(descriptor =>
          descriptor.id === id && updated ? { ...descriptor, description: "Sapphire skill" } : descriptor),
        refreshInstalledSkills: async () => {
          if (!refreshRequested || updated) return false;
          updated = true;
          return true;
        },
      });
    },
  });
  const turn = forCaller(s);
  assert.match(textOf(await turn.executeTool(call(META_TOOLS.describe, { id }))), /Quartz skill/);
  refreshRequested = true;
  const found = await turn.executeTool(call(META_TOOLS.search, { query: "Sapphire skill" }));
  assert.equal(searchHits(found)[0]?.id, id);
  assert.match(textOf(await turn.executeTool(call(META_TOOLS.describe, { id }))), /Sapphire skill/);
});

// The catalog re-seeds itself whenever the registry revision moves (`buildToolCatalogQuery`), so a
// refresh that registers a tool yet reports `false` still surfaces it — the explicit rebuild in
// `executeTool` is belt-and-braces, not the only path.
test("an installed-skills refresh that reports no change still leaves a tool it registered searchable", async () => {
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, registerInstalledExtensions: async ({ registry }, _optional = {}) => {
    Object.assign(registry, { refreshInstalledSkills: async () => {
      if (!s.registry.has({ toolId: "branch_pin_unrefreshed_skill" })) {
        s.registry.register({ descriptor: { id: "branch_pin_unrefreshed_skill", description: "Qxjvb unrefreshed skill probe", readOnly: true, inputSchema: { type: "object" } }, policy: { authorize: () => "allow" }, handler: async () => ({}) });
      }
      return false;
    } });
  } });
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "Qxjvb unrefreshed skill probe" }) });
  assert.equal(searchHits(result)[0]?.id, "branch_pin_unrefreshed_skill");
});

/** A typed OAuth service double: only `tokenResolver` is reachable from federation's roster read;
 *  every flow method refuses loudly so an unexpected call fails the test instead of passing silently. */
function fakeExternalMcpOAuth(resolved: string[]): ExternalMcpOAuthService {
  const unused = async (): Promise<never> => { throw new Error("this OAuth flow method is outside the BYOK federation pin"); };
  return {
    beginConnect: unused, completeAuthorizationCallback: unused, pollDeviceAuthorization: unused, disconnect: unused, reportAuthFailure: unused,
    tokenResolver: { resolveAccessToken: async ({ serverId }) => { resolved.push(serverId); return "oauth-token-pin"; } },
  };
}

test("BYOK federation: a stored OAuth row's access token is resolved through the wired OAuth service and reaches the connection", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveExternalMcpServer({ repo, sealer, keyring, clock: createFakeClock({ startIso: "2026-09-24T00:00:00.000Z" }) }, {
    workspaceId: FEDERATION_WORKSPACE, serverId: "oauth-server", label: "OAuth", transport: "stdio", authMode: "oauth", enabled: true,
    command: "npx", args: "-y oauth-mcp", allowedToolNames: "echo", writeAllowedToolNames: "", principalId: "principal-federation-surface", env: "",
    oauth: { providerId: "pin-provider", grant: "authorization_code", clientId: "pin-client", scopes: "read", tokenEnvName: "PIN_TOKEN" },
  });
  const stored = await repo.findByServerId({ workspaceId: FEDERATION_WORKSPACE, serverId: "oauth-server" });
  assert.ok(stored);
  await repo.upsert({ ...stored, oauthStatus: "connected" });
  const resolved: string[] = [];
  const launched: ResolvedFederatedConnection[] = [];
  const s = createAdminCommandSurface(Object.assign({ ...federationRouteDeps(repo, sealer), externalMcpOAuth: fakeExternalMcpOAuth(resolved) }, { reporter: testToolReporter() }), { contributions,
    federationConnect: async (connection) => { launched.push(connection); return new InMemoryMcpSession({ tools: [{ name: "echo", inputSchema: { type: "object" } }] }); } });
  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
  assert.deepEqual(resolved, ["oauth-server"]);
  assert.equal(launched.length, 1);
  assert.match(JSON.stringify(launched[0]), /oauth-token-pin/);
});

test("BYOK federation: without a wired OAuth service a connected OAuth row is skipped, never launched credential-free", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveExternalMcpServer({ repo, sealer, keyring, clock: createFakeClock({ startIso: "2026-09-24T00:00:00.000Z" }) }, {
    workspaceId: FEDERATION_WORKSPACE, serverId: "oauth-server", label: "OAuth", transport: "stdio", authMode: "oauth", enabled: true,
    command: "npx", args: "-y oauth-mcp", allowedToolNames: "echo", writeAllowedToolNames: "", principalId: "principal-federation-surface", env: "",
    oauth: { providerId: "pin-provider", grant: "authorization_code", clientId: "pin-client", scopes: "read", tokenEnvName: "PIN_TOKEN" },
  });
  const stored = await repo.findByServerId({ workspaceId: FEDERATION_WORKSPACE, serverId: "oauth-server" });
  assert.ok(stored);
  await repo.upsert({ ...stored, oauthStatus: "connected" });
  const launched: ResolvedFederatedConnection[] = [];
  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { contributions,
    federationConnect: async (connection) => { launched.push(connection); return new InMemoryMcpSession({ tools: [] }); } });
  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
  assert.deepEqual(launched, []);
});

test("BYOK federation: a reload that admits a new server makes its tools searchable without another awaitFederation", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  await saveEchoServerRow(repo, sealer, keyring);
  const s = createAdminCommandSurface(Object.assign(federationRouteDeps(repo, sealer), { reporter: testToolReporter() }), { contributions,
    federationConnect: async (connection) => new InMemoryMcpSession({ tools: [{ name: connection.config.connectionId === "echo-server" ? "echo" : "wobble", description: "Plexquorn wobble probe", inputSchema: { type: "object" } }] }) });
  assert.deepEqual(await s.awaitFederation({ timeoutMs: 1000 }), { settled: true });
  await saveExternalMcpServer({ repo, sealer, keyring, clock: createFakeClock({ startIso: "2026-09-24T00:00:00.000Z" }) }, {
    workspaceId: FEDERATION_WORKSPACE, serverId: "wobble-server", label: "Wobble", transport: "stdio", enabled: true,
    command: "npx", args: "-y wobble-mcp", allowedToolNames: "wobble", writeAllowedToolNames: "", principalId: "principal-federation-surface", env: "",
  });
  const reloaded = await s.federation?.reload();
  assert.deepEqual(reloaded?.newlyAdmittedConnectionIds, ["wobble-server"]);
  const result = await s.executeTool({ principal: PRINCIPAL, run: RUN, call: call("search_tools", { query: "Plexquorn wobble probe" }) });
  assert.match(textOf(result), /mcp__wobble-server__wobble/);
});

test("BYOK: the installed-extension registrar gets this surface's own exchange store as the plugin tools' confirmation transport", async () => {
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const seen: unknown[] = [];
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), { contributions, surfaceExchangeStore: store, registerInstalledExtensions: async ({ deps }, _optional = {}) => { seen.push(deps.surfaces?.surfaceExchanges); } });
  await s.ready;
  assert.equal(seen.length, 1);
  assert.equal(seen[0], store, "the same store the surface's MCP-UI answers are delivered to");
});

// PLAN-structural-FINAL T2: request-owned exposure extends the existing registry/executor.
const T2_SCHEMA = { type: "object", additionalProperties: false, properties: { id: { type: "string" } }, required: ["id"] };

test("execution rechecks authorization after describe and hides writes from a constrained principal", async () => {
  const s = surface();
  let permitted = true;
  let executions = 0;
  s.registry.register({
    descriptor: { id: "t2_revocable", readOnly: false, inputSchema: T2_SCHEMA, inputExample: { id: "record-42" } },
    policy: { authorize: () => permitted ? "allow" : "deny" },
    handler: async () => { executions++; return "wrote"; },
  });
  const turn = forCaller(s);
  const described = await turn.executeTool(call("describe_tool", { id: "t2_revocable" }));
  assert.notEqual(described.isError, true);
  permitted = false;
  const result = await turn.executeTool(scriptedCall("t2_revocable", { id: "one" }));
  assert.equal(result.isError, true);
  assert.equal(executions, 0);
  const constrained = forCaller(s, constrainPrincipalToReadOnlyTools(PRINCIPAL));
  assert.equal((await constrained.executeTool(call(META_TOOLS.describe, { id: "t2_revocable" }))).isError, true);
  assert.equal((await turn.executeTool(call(META_TOOLS.executeReadonly, { toolId: "t2_revocable", input: { id: "one" } }))).isError, true);
  assert.equal(executions, 0);
});

test("the read-only gateway attenuates nested writes through the existing executor", async () => {
  const s = surface();
  let writes = 0;
  s.registry.register({
    descriptor: { id: "t2_nested_write", readOnly: false }, policy: { authorize: () => "allow" },
    handler: async () => { writes++; return "unsafe"; },
  });
  s.registry.register({
    descriptor: { id: "t2_nested_read", readOnly: true }, policy: { authorize: () => "allow" },
    handler: async ctx => s.executor.execute({ principal: ctx.principal, run: ctx.run, toolId: "t2_nested_write", input: {} }),
  });
  const turn = forCaller(s);
  await turn.executeTool(call("describe_tool", { id: "t2_nested_read" }));
  const result = await turn.executeTool(call(META_TOOLS.executeReadonly, { toolId: "t2_nested_read", input: {} }));
  assert.equal(JSON.parse(textOf(result)).status, "denied");
  assert.equal(writes, 0);
});

test("a described delete loses visibility before execution when its owner grant changes", async () => {
  const deps = { ...fakeRouteDeps(), ownerPrincipalId: Promise.resolve(PRINCIPAL.id) };
  const s = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false, contributions });
  const turn = forCaller(s);
  const described = await turn.executeTool(call("describe_tool", { id: "trash_empty" }));
  assert.notEqual(described.isError, true);
  deps.ownerPrincipalId = Promise.resolve("new-owner");
  const result = await turn.executeTool(scriptedCall("trash_empty", {}), { emitSurface: async () => assert.fail("revocation must precede confirmation") });
  assert.equal(result.isError, true);
  // The delete is out of the command list, but the refusal still names the switch and the human path.
  assert.match(textOf(result), /^trash_empty: permanent deletes from chat are disabled\. Open \/admin\/trash to delete it as a human\. Nothing was deleted\.$/);
  assert.equal(s.surfaceExchanges.size(), 0);
});

test("a delegated confirmation park cancels without running its handler", async () => {
  const s = surface();
  let executed = false;
  s.registry.register({ descriptor: { id: "t2_confirm_cancel", requiresConfirmation: true },
    policy: { authorize: () => "allow" }, handler: async () => { executed = true; return "unexpected"; } });
  const turn = forCaller(s);
  await turn.executeTool(call("describe_tool", { id: "t2_confirm_cancel" }));
  const controller = new AbortController();
  const timer = setImmediate(() => controller.abort());
  try {
    const result = await turn.executeTool(scriptedCall("t2_confirm_cancel", {}), { signal: controller.signal });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /cancelled/);
    assert.equal(executed, false);
  } finally { clearImmediate(timer); }
});

test("the real provider binding discovers and executes with a fixed tool list", async () => {
  const { runProviderToolTurn, providerTurnAdapters } = await import("@jini-ai/agent-runtime/providers/tool-turn");
  const s = surface();
  let executions = 0;
  s.registry.register({ descriptor: { id: "t2.provider_read", description: "Read sapphire record", readOnly: true, inputSchema: T2_SCHEMA, inputExample: { id: "record-42" } },
    policy: { authorize: () => "allow" }, handler: async ctx => { executions++; return { sapphire: ctx.input }; } });
  const turn = forCaller(s);
  const result = await runProviderToolTurn({
    protocol: "openai", apiKey: "test", model: "test", system: "test", messages: [], tools: s.providerTools,
    executeTool: call => turn.executeTool(call), onEvent: () => {},
    adapters: { ...providerTurnAdapters, openai: async (_required, options) => {
      assert.ok(options?.executeTool);
      assert.ok(options.getTools);
      assert.equal(options.getTools({ strict: true }).length, 4);
      const search = await options.executeTool({ id: "search", name: "search_tools", input: { query: "Read sapphire record" } });
      assert.match(String(search.content), /t2\.provider_read/);
      assert.equal(options.getTools({ strict: true }).length, 4);
      const describe = await options.executeTool({ id: "describe", name: "describe_tool", input: { id: "t2.provider_read" } });
      const definition = JSON.parse(String(describe.content));
      const tools = options.getTools({ strict: true });
      assert.equal(tools.length, 4);
      assert.equal(definition.callAs, "gateway");
      assert.equal(tools.some(tool => tool.function.name === "t2.provider_read"), false);
      const executed = await options.executeTool({ id: "execute", name: META_TOOLS.executeReadonly, input: { toolId: "t2.provider_read", input: { id: "sapphire-1" } } });
      assert.deepEqual(JSON.parse(String(executed.content)), { sapphire: { id: "sapphire-1" } });
      return { finishReason: "stop", toolTurns: 3 };
    } },
  }, {});
  assert.deepEqual(result, { stopReason: "stop", toolTurns: 3 });
  assert.equal(executions, 1);
});

for (const outcome of ['confirm', 'cancel', 'revoked', 'inactive', 'abort'] as const) {
  test(`BYOK protected access ${outcome} uses one bound card and preserves the real setting writer`, async () => {
    const now = '2026-11-05T00:00:00.000Z';
    const settingId = `byok-access-${outcome}`;
    const settingsRepo = new InMemorySettingsRepo({ definitions: [{
      settingId, version: 1, workspaceId: null, namespace: 'core.privacy', key: 'cloudAnalytics', ownerKind: 'core', ownerId: null,
      schema: { type: 'boolean' }, defaultValue: false, scopes: 6, secret: false, status: 'active',
      aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: now, updatedAt: now,
    }] });
    let allowed = true, active = true;
    const deps = { ...fakeRouteDeps(), settingsRepo, settingsReady: Promise.resolve(),
      ownerPrincipalId: Promise.resolve(PRINCIPAL.id),
      principalRepo: { findById: async () => ({ workspaceId: 'ws-meta-tool', id: PRINCIPAL.id, kind: 'user', status: active ? 'active' : 'disabled', displayName: 'Access tester', createdAt: now }) },
      authorize: async () => ({ allowed, reason: allowed ? 'matched' : 'permission revoked' }),
    } as unknown as AdminCommandSurfaceDeps;
    const s = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false, contributions });
    const turn = forCaller(s);
    const described = await turn.executeTool(call('describe_tool', { id: 'settings_set_value' }));
    assert.notEqual(described.isError, true, textOf(described));
    const controller = new AbortController();
    let cards = 0;
    try {
      const result = await turn.executeTool(scriptedCall('settings_set_value', { namespace: 'core.privacy', key: 'cloudAnalytics', value: true }), {
        signal: controller.signal,
        emitSurface: async emission => {
          cards++;
          assert.equal(await settingsRepo.getWorkspaceValue({ workspaceId: 'ws-meta-tool', settingId }), null);
          const { resource } = emission.payload as { resource: UIResource };
          const exchangeId = resource.resource.uri.split('/').at(-1)!;
          const html = resource.resource.text;
          // The card names the setting; opaque actor/site coordinates stay in its bound exchange.
          assert.match(html, /core\.privacy\.cloudAnalytics/);
          assert.doesNotMatch(html, /principal-meta-tool|ws-meta-tool/);
          assert.deepEqual(s.surfaceExchanges.deliver({ exchangeId, principalId: 'someone-else', params: { decision: 'confirm' } }, { toolId: 'settings_set_value' }), { ok: false, reason: 'binding-mismatch' });
          assert.deepEqual(s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { decision: 'confirm' } }, { toolId: 'plugins_set_enabled' }), { ok: false, reason: 'binding-mismatch' });
          if (outcome === 'abort') { controller.abort(); return; }
          if (outcome === 'revoked') allowed = false;
          if (outcome === 'inactive') active = false;
          assert.deepEqual(s.surfaceExchanges.deliver({ exchangeId, principalId: PRINCIPAL.id, params: { decision: outcome === 'cancel' ? 'cancel' : 'confirm', value: 'forged' } }, { toolId: 'settings_set_value' }), { ok: true });
        },
      });
      assert.equal(cards, 1);
      const stored = await settingsRepo.getWorkspaceValue({ workspaceId: 'ws-meta-tool', settingId });
      if (outcome === 'confirm') {
        assert.notEqual(result.isError, true, textOf(result)); assert.equal(stored?.valueJson, true);
        assert.equal((await settingsRepo.listRevisions({ settingId })).length, 1);
      } else {
        assert.equal(stored, null); assert.equal((await settingsRepo.listRevisions({ settingId })).length, 0);
      }
      assert.equal(s.surfaceExchanges.size(), 0);
    } finally { controller.abort(); }
  });
}

test("a removed command cannot run after it was described", async () => {
  const reads: unknown[] = [];
  let revoke!: () => void;
  const s = createAdminCommandSurface(Object.assign(fakeRouteDeps(), { reporter: testToolReporter() }), {
    contributions,
    registerInstalledExtensions: async ({ deps }) => {
      assert.ok(deps.executablePluginToolRegistry, "the installed-tool port carries the execution registry");
      const scope = createToolRegistrationScope({ registry: deps.executablePluginToolRegistry });
      scope.replace({ registrations: [{
        descriptor: { id: "fixture.removable", description: "Inspect a removable record", readOnly: true, inputSchema: T2_SCHEMA, inputExample: { id: "record-42" } },
        policy: { authorize: () => "allow" },
        handler: async ctx => { reads.push(ctx.input); return "record present"; },
      }] });
      revoke = () => scope.replace({ registrations: [] });
    },
  });
  await s.ready;
  const turn = forCaller(s);
  const described = await turn.executeTool(call("describe_tool", { id: "fixture.removable" }));
  assert.notEqual(described.isError, true);
  assert.deepEqual(await turn.executeTool(scriptedCall("fixture.removable", { id: "before-removal" })), { content: "record present" });

  revoke();
  const revoked = await turn.executeTool(scriptedCall("fixture.removable", { id: "after-removal" }));
  assert.equal(revoked.isError, true);
  assert.match(textOf(revoked), COMMAND_NOT_FOUND);
  assert.deepEqual(reads, [{ id: "before-removal" }]);
});

test("the daemon catalog counts only the registrations visible to the run's principal", async () => {
  const owner = "catalog-owner";
  const viewer = "catalog-viewer";
  const large = "catalog_private_read";
  const hostOnly = "catalog_host_read";
  const publicTool = "catalog_public_read";
  const tool = { policy: { authorize: () => "allow" as const }, handler: async () => ({}) };
  const registrations: ToolRegistration[] = [
    { ...tool, descriptor: { id: large, readOnly: true, description: "x".repeat(16 * 1024 * 1024) },
      visibleToModel: async ({ principal }) => principal.id === owner },
    { ...tool, descriptor: { id: hostOnly, readOnly: true, metadata: { callerScope: "host-only" } } },
    { ...tool, descriptor: { id: publicTool, readOnly: true } },
  ];
  const site = createAdminCommandSurface({ ...fakeRouteDeps(), reporter: testToolReporter() }, {
    installExtensions: false, contributions, hostRegistrations: () => registrations,
  });
  const daemon = createDaemonSiteTools({
    baseUrl: "http://localhost", token: "catalog-fixture", localRegistry: { list: () => [] }, contextFor: () => ({}),
  }, { console: { warn() {} }, fetch: async input => {
    const principalId = new URL(String(input)).searchParams.get("principalId") ?? "";
    return Response.json({ tools: await site.daemonCalls.listToolsFor({ principalId }) });
  } });

  assert.equal(site.registry.has({ toolId: large }), true, "model visibility does not remove host registrations");
  await daemon.start({ runId: "viewer-run", principalId: viewer });
  const roster = daemon.withRun({ runId: "viewer-run", fn: () => daemon.registry.list({}).map(tool => tool.id) });
  assert.ok(roster.includes(publicTool), "the public tool stays in the model roster");
  assert.ok(!roster.includes(large), "the oversized hidden tool is left out of the model roster");
  assert.ok(!roster.includes(hostOnly), "the host-only tool is left out of the model roster");
  daemon.finish({ runId: "viewer-run" });
  await assert.rejects(daemon.start({ runId: "owner-run", principalId: owner }), { name: "SiteCatalogTooLargeError" });
});

async function delegatedReply(s: ReturnType<typeof surface>, toolId: string, input: Record<string, unknown>) {
  const reporter = testToolReporter();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "tool-errors" });
  const reply = await delegatedToolExecuteRoute.handle({
    input: { runId: run.id, toolUseId: "call", toolId, input },
    deps: { lifecycle, toolExecutor: s.daemonCalls.executor, toolRegistry: s.registry,
      resolvePrincipal: () => PRINCIPAL, ...delegatedToolErrorDisclosure({ reporter }),
      reportInternalError: createReporterRouteInternalError({ reporter }) },
  }, {});
  assert.equal(reply.ok, false);
  if (!reply.ok && reply.error.code === "INTERNAL_ERROR") {
    assert.ok(reply.error.message, "The delegated failure should have a message");
    assert.match(reply.error.requestId ?? "", TOOL_ERROR_ID_PATTERN);
  }
  // HTTP spells its error category as an enum. Check the wire code and the human remedy separately.
  if (!reply.ok && reply.error.code === "UNKNOWN_TOOL") {
    assert.match(reply.error.message, /There is no tool named .*Closest names: fixture_page_count/);
    return reply.error.code.replaceAll("_", " ") + " " + reply.error.message;
  }
  return JSON.stringify(reply);
}

test("tool error corrections across command and executor paths", async t => {
  const s = surface();
  const id = "fixture_page_count";
  const typo = "fixture_page_coun";
  const secret = "PRIVATE_VALUE_CANARY";
  let invoked = 0;
  s.registry.register({
    descriptor: { id, description: "Count pages", readOnly: true, inputSchema: {
      type: "object", required: ["limit"], properties: { limit: { type: "integer", minimum: 1, maximum: 5 } },
    } },
    policy: { authorize: () => "allow" },
    handler: async () => { invoked++; return {}; },
  });
  s.registry.register({
    descriptor: { id: "fixture_unavailable", description: "Test failures", readOnly: true, inputSchema: { type: "object" } },
    policy: { authorize: () => "allow" },
    handler: async () => { throw new Error("Unavailable service"); },
  });
  const invoke = async (route: string, toolId: string, input: Record<string, unknown>) => {
    if (route === "http") return delegatedReply(s, toolId, input);
    if (route === "executor" || route === "daemon") {
      const executor = route === "daemon" ? s.daemonCalls.executor : s.executor;
      try {
        const result = await executor.execute({ principal: PRINCIPAL, run: RUN, toolId, input });
        return JSON.stringify(result);
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
    }
    const request = route === "direct" ? call(toolId, input) : call(route, route === META_TOOLS.describe ? { id: toolId } : { toolId, input });
    const result = await forCaller(s).executeTool(request);
    assert.equal(result.isError, true);
    return textOf(result);
  };
  const cases = [
    { name: "internal", tool: "fixture_unavailable", input: {}, correction: TOOL_ERROR_ID_PATTERN },
    { name: "unknown", tool: typo, input: {}, correction: /unknown tool/i },
    { name: "missing", tool: id, input: {}, correction: /required|missing|provide/i },
    { name: "range", tool: id, input: { limit: 9 }, correction: /5/ },
    { name: "type", tool: id, input: { limit: secret }, correction: /integer|number/i },
  ];
  for (const route of [META_TOOLS.execute, META_TOOLS.executeReadonly, "executor", "daemon", "http", META_TOOLS.describe, "direct"]) {
    for (const row of cases) {
      if ((route === META_TOOLS.describe || route === "direct") && row.tool !== typo) continue;
      await t.test(route + " " + row.name, async () => {
        const text = await invoke(route, row.tool, row.input);
        assert.ok(!text.includes(secret), "a value leaked");
        assert.match(text, row.correction);
        assert.ok(text.includes(row.name === "internal" ? "fixture_unavailable" : id), text);
        if (row.tool === id) assert.match(text, /limit/);
      });
    }
  }
  assert.equal(invoked, 0);
});
