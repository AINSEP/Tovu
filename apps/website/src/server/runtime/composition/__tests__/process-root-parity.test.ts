import { assertIsolatedCatalogPath } from "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";



import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import {
  listDuplicateResourceHandlers,
  resetDuplicateResourceHandlersForTests,
} from "#src/assistant/duplicate-resource-registry";
import { listPublishContentContributors, resetPublishContentContributorsForTests } from "#src/features/publish-content/type-registry";


import { createRouteDeps } from "../app.js";
import { createAssistantByokModule } from "../modules/assistant-byok.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import { PERMANENT_DELETE_TOOL_IDS } from "#src/contracts/headless/index";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
};

/**
 * @file Architecture pass P1 (2026-09-24, `ADS-memory/.local-artifacts/architecture-pass-2026-09-24.md`
 * C1/C8): several process roots — `createApp` (via `createAssistantByokModule`, which it builds
 * directly, see `app.ts:1724`), the in-process BYOK host (`modules/assistant-byok.ts`), and the
 * spawned agent daemon (`agent-daemon-server.ts`) — each build their own tool registry and
 * publish-content type registry through the SAME registrar manifest and host seams
 * (`assistant/tool-contribution-registry.ts`, `assistant/duplicate-resource-registry.ts`,
 * `features/publish-content/type-registry.ts`), which start empty every process boot. Normal and
 * derived tool contributions now use explicit core instances; the other two host seams retain
 * their existing lifecycle. Nothing
 * asserted the three roots end up with the same registries — that gap is exactly what shipped
 * f0cfd0c67 (the daemon never registered publish-content types, so the assistant said "nothing to
 * publish" on a site with 33 pages and 6 posts; regression-pinned separately in
 * `tool-catalog-publish-content-types.test.ts`).
 *
 * This file is the general parity test: it builds the tool id set, the publish-content type set, and
 * the duplicate-resource-handler set through (a) the shared `installFirstPartyToolContributors()` +
 * `buildAssistantToolRegistrations()` base every root calls, (b) `createAssistantByokModule`'s real
 * surface (the exact object `createApp` builds at `app.ts:1724` and `assistant-byok.ts`'s own real
 * caller), and (c) execution of the agent daemon's actual construction statements
 * (`agent-daemon-server.ts:395-444`), and asserts they are equal — modulo the ONE documented,
 * commented gap below. No production call site changes in this slice; this file only reads the
 * existing registration seams.
 */

// Empty as of the F4a fix (`ADS-memory/.local-artifacts/fix-plan-tool-design-2026-09-24.md`, S1):
// `createAssistantByokModule`'s surface now calls the identical `registerInstalledExtensionTools`
// pass (`assistant/installed-extension-tools.ts`) the daemon does — see `buildByokRole`'s own
// `await byok.toolSurface.ready` below — so the agent-plugin/skill/capability families that used to
// be daemon-only are no longer a documented gap. Kept as a named, typed allow-list (rather than
// deleted outright) so a REAL future daemon-only id has somewhere to be recorded with a reason,
// exactly like the one entry it used to hold.
const KNOWN_DAEMON_ONLY_EXTRA_TOOL_IDS: ReadonlySet<string> = new Set([]);

// The three chat-attachment tools BYOK's surface hosts for the agent daemon's tool RPC (ADR-070,
// `modules/assistant-tool-exec.ts`'s `buildDaemonAttachmentTools`). The real daemon registers its own
// copies at module top level in `agent-daemon-server.ts`, which `buildDaemonToolSurface`'s seam does
// not run, so the seam lacks them; W3-C removes the daemon's copies and this list becomes the only owner.
const SERVER_HOSTED_ATTACHMENT_TOOL_IDS: readonly string[] = ["chat_list_pending_attachments", "library_save_attachment", "media_promote_chat_attachment"];

/**
 * RESOLVED (owner ruling, architecture pass P1 finding C1 — closed 2026-09-24, S1 above closed the
 * installed-extension-tools third of this gap; `design-byok-external-mcp-2026-09-24.md`'s S1-S6
 * closed the rest): `assistant-byok.ts`'s `createAssistantByokModule` (and therefore `createApp`,
 * which builds its BYOK surface through it) now calls the SAME `attachAssistantToolExtensions`
 * (`assistant/installed-extension-tools.ts`) the daemon calls (`agent-daemon-server.ts`'s own
 * `start()`), which in turn calls `registerInstalledAgentPluginTools`, `registerInstalledSkillTools`,
 * and `registerEnabledPluginCapabilityTools`, THEN builds (but does not start) a `FederationRuntime` —
 * a BYOK chat can now see an installed Agent Plugin's tool, an installed Agent Skill's tool, an
 * enabled plugin-runtime capability tool (proven below with a real installed-skill fixture — with
 * zero skills installed the two builds would coincidentally agree either way, which would hide
 * exactly the drift this file exists to catch — and, for `search_tools` specifically, the dedicated
 * "BYOK's search_tools catalog finds an installed skill" test further down), and, once a turn awaits
 * `AdminCommandSurface.awaitFederation`, the owner's connected external MCP servers and the Supabase
 * preset too. `federation.started === false` immediately after construction (proven in the
 * dedicated federation test below) is what makes this free at boot: BYOK starts federation lazily
 * on the first API-mode turn instead of the daemon's eager `start()`-time admission, per
 * `installed-extension-tools.ts`'s own header.
 *
 * `KNOWN_DAEMON_ONLY_EXTRA_TOOL_IDS` stays empty, but for a narrower reason than before: this file's
 * `buildByokRole`/`buildDaemonRole` seams never call `federation.start()` on either side (a real
 * admission needs a live MCP subprocess, out of scope for a unit test), so no `mcp__`-prefixed
 * federated id is ever contributed to either role's snapshot here today — there is no live gap left
 * to allow-list, only an untested one. If this file ever grows an in-memory federation fixture that
 * admits a connection on one side and not the other, any resulting id must be resolved here the same
 * way any other drift would be, not added to this allow-list by default.
 */

async function withEmptyAgentPluginsDir<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-process-root-parity-agent-plugins-"));
  const previous = process.env.TOVU_AGENT_PLUGINS_DIR;
  process.env.TOVU_AGENT_PLUGINS_DIR = dir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

const INCIDENT_RESPONSE_SKILL_MD = `---
name: incident-response
version: 1.0.0
description: Use when handling production incidents, defining severity and escalation, writing runbooks, or facilitating blameless post-mortems and SLO-driven follow-up.
---

# Skill: Incident Response

Use this for production outages, degraded services, rollback decisions, runbooks, and post-mortems.
`;

/**
 * Isolates `TOVU_SKILLS_DIR` to a fresh, empty temp dir — the skills-side counterpart to
 * {@link withEmptyAgentPluginsDir}. Needed as of S1 (`registerInstalledExtensionTools`, F4a): BYOK now
 * reads BOTH the real agent-plugins tree AND the real skills tree for `routeDeps.workspaceId`, and
 * this repo's dev checkout has real installed content for that workspace on disk
 * (`sites/tovu-com/skills/ws/workspace-local/incident-response/` — the SAME id this file's own
 * `withOneInstalledSkill` fixture uses, confirmed empirically, not assumed). Without this, the
 * "identical sets" test below would pick up that real skill (and the daemon construction seam's real
 * agent-plugins) as spurious BYOK-only ids that `buildBaseRole` never had, failing for a reason that
 * has nothing to do with this file's own fixtures.
 */
async function withEmptySkillsDir<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-process-root-parity-skills-empty-"));
  const previous = process.env.TOVU_SKILLS_DIR;
  process.env.TOVU_SKILLS_DIR = dir;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.TOVU_SKILLS_DIR;
    else process.env.TOVU_SKILLS_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

/** Boot only after both folder overrides exist, then write the skill into that pinned layout. */
async function withOneInstalledSkill<T>(fn: (routeDeps: ReturnType<typeof createRouteDeps>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-process-root-parity-skills-"));
  const previous = process.env.TOVU_SKILLS_DIR;
  process.env.TOVU_SKILLS_DIR = dir;
  try {
    const routeDeps = createIsolatedRouteDeps();
    await routeDeps.identityReady;
    const skillDir = path.join(routeDeps.skillLayout.forWorkspace({ workspaceId: routeDeps.workspaceId }).root, "incident-response");
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), INCIDENT_RESPONSE_SKILL_MD, "utf8");
    return await fn(routeDeps);
  } finally {
    if (previous === undefined) delete process.env.TOVU_SKILLS_DIR;
    else process.env.TOVU_SKILLS_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

/** Reject ambient owner folders before boot, and check the pinned result before extension reads.
 * A folder override applied after createRouteDeps is too late since ac0d0db40.
 */
function createIsolatedRouteDeps(): ReturnType<typeof createRouteDeps> {
  const pluginRoot = process.env.TOVU_AGENT_PLUGINS_DIR;
  const skillRoot = process.env.TOVU_SKILLS_DIR;
  assert.ok(pluginRoot, "Set the temporary Agent Plugins folder before boot.");
  assert.ok(skillRoot, "Set the temporary Skills folder before boot.");
  for (const root of [pluginRoot, skillRoot]) assertIsolatedCatalogPath({ root }, { fixtureRoot: tmpdir() });
  const routeDeps = createRouteDeps();
  assert.equal(routeDeps.agentPluginLayout.root, pluginRoot, "Agent Plugins must use the pre-boot fixture.");
  assert.equal(routeDeps.skillLayout.root, skillRoot, "Skills must use the pre-boot fixture.");
  return routeDeps;
}

interface RoleSnapshot {
  readonly ids: ReadonlySet<string>;
  /** BYOK only: its registry read outside any principal's scope. */
  readonly unscopedIds?: ReadonlySet<string>;
  readonly publishContentTypes: readonly string[];
  readonly duplicateResources: readonly string[];
}

function currentPublishContentTypes(): readonly string[] {
  return listPublishContentContributors()
    .map((c) => c.entityType)
    .sort();
}

function currentDuplicateResources(): readonly string[] {
  return listDuplicateResourceHandlers()
    .map((c) => c.resource)
    .sort();
}

/** (a) The shared base every real root calls before building its own registry — see
 *  `tool-catalog-manifest.ts`'s own header, "Real callers". */
function buildBaseRole(routeDeps: ReturnType<typeof createRouteDeps>): RoleSnapshot {
  contributions.contributors.clear({});
  resetPublishContentContributorsForTests();
  resetDuplicateResourceHandlersForTests();
  installFirstPartyToolContributors({ contributions });
  const ids = new Set(buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps }), { surfaces: undefined, options: { contributions } }).map((r) => r.descriptor.id));
  return { ids, publishContentTypes: currentPublishContentTypes(), duplicateResources: currentDuplicateResources() };
}

/** (b) The real `createAssistantByokModule` surface — the exact object `createApp` builds at
 *  `app.ts:1724` and hands to both the admin BYOK route and the daemon-proxy's redemption store.
 *  Awaits `toolSurface.ready` before reading the registry, so the installed-extension-tools pass
 *  (S1's fix) has already been applied — the same wait `modules/assistant-byok.ts`'s real turn route
 *  performs once per boot; see `AdminCommandSurface.ready`'s own doc. */
async function buildByokRole(routeDeps: ReturnType<typeof createRouteDeps>, asked?: OwnerDesktopView): Promise<RoleSnapshot> {
  contributions.contributors.clear({});
  resetPublishContentContributorsForTests();
  resetDuplicateResourceHandlersForTests();
  const byok = createAssistantByokModule({ reporter: testToolReporter(), routeDeps }, asked ? { localAccess: asked.localAccess } : {}); // calls installFirstPartyToolContributors() itself
  await byok.toolSurface.ready;
  // Asked by a principal, BYOK answers with that principal's view: the same per-principal discovery
  // (permanent-delete grant, owner-only controls) a BYOK turn searches inside.
  const unscopedIds = new Set(byok.toolSurface.registry.list({}).map((d) => d.id));
  const ids = asked ? new Set((await byok.toolSurface.daemonCalls.listToolsFor({ principalId: asked.principalId, adminSessionChat: true })).map((d) => d.id)) : unscopedIds;
  return { ids, unscopedIds, publishContentTypes: currentPublishContentTypes(), duplicateResources: currentDuplicateResources() };
}

/** A Desktop site asked by its owner. Owner chats inherit the admin's permanent-delete grant and see
 *  the owner-only local access controls, so both roles must be asked the same way to be comparable. */
interface OwnerDesktopView {
  readonly principalId: string;
  readonly localAccess: NonNullable<NonNullable<Parameters<typeof createAssistantByokModule>[1]>["localAccess"]>;
}

async function ownerDesktopView(routeDeps: ReturnType<typeof createRouteDeps>): Promise<OwnerDesktopView> {
  await routeDeps.identityReady;
  return {
    principalId: await routeDeps.ownerPrincipalId,
    localAccess: {
      mode: () => "open",
      set: async ({ localAccess }) => ({ localAccess }),
      acceptsCapability: () => false,
      appendCookie: () => {},
    },
  };
}

/** A Desktop site's local access host, so owner discovery shows the owner-only controls. */
const OWNER_LOCAL_ACCESS: NonNullable<NonNullable<Parameters<typeof createAssistantByokModule>[1]>["localAccess"]> = {
  mode: () => "open",
  set: async ({ localAccess }) => ({ localAccess }),
  acceptsCapability: () => false,
  appendCookie: () => {},
};

/** (b2) The same BYOK root as the daemon asks it: per-principal discovery as the owner's signed-in chat. Since
 *  d1c1fbd9ae3/9825994693b an owner's discovery includes the permanent-delete tools (their human
 *  card still gates every effect), while the static `registry.list({})` view above hides them under
 *  the default OFF policy. Daemon-vs-BYOK drift is only meaningful between like views. */
async function buildByokOwnerToolIds(routeDeps: ReturnType<typeof createRouteDeps>): Promise<ReadonlySet<string>> {
  contributions.contributors.clear({});
  resetPublishContentContributorsForTests();
  resetDuplicateResourceHandlersForTests();
  await routeDeps.identityReady;
  const byok = createAssistantByokModule({ reporter: testToolReporter(), routeDeps }, { localAccess: OWNER_LOCAL_ACCESS });
  await byok.toolSurface.ready;
  const tools = await byok.toolSurface.daemonCalls.listToolsFor({ principalId: await routeDeps.ownerPrincipalId, adminSessionChat: true });
  return new Set(tools.map((d) => d.id));
}

/** (c) Execute the daemon's own construction statements and installed-extension attach seam.
 * No boot order or argument bag is reimplemented here; the helper supplies only external ports.
 * Federation is constructed without connecting, and full process readiness remains integration work. */
async function buildDaemonRole(routeDeps: ReturnType<typeof createRouteDeps>): Promise<RoleSnapshot> {
  contributions.contributors.clear({});
  resetPublishContentContributorsForTests();
  resetDuplicateResourceHandlersForTests();
  const { buildDaemonToolSurface } = await import("../../../inbound/assistant/__tests__/helpers/daemon-tool-surface.js");
  // A Desktop site asked by its owner: the daemon learns the server's catalog through per-principal
  // discovery, so any other view would hide the owner-only local access controls BYOK registers.
  const registry = await buildDaemonToolSurface(routeDeps, await ownerDesktopView(routeDeps));
  const ids = new Set(registry.list({}).map((d) => d.id));
  return { ids, publishContentTypes: currentPublishContentTypes(), duplicateResources: currentDuplicateResources() };
}

test("BYOK adds only its run-scoped guidance loader to the shared base and preserves all resource sets", async () => {
  // `base` never calls the installed-extension-tools registrars, so it can never see this dev
  // checkout's own real installed agent-plugins/skills for `routeDeps.workspaceId` — `byok` now does
  // (S1's fix), so it needs the same "nothing installed" isolation the daemon construction tests below
  // already use, or this comparison would fail on THIS repo's own real dev-site fixtures rather than
  // on anything this test is actually meant to catch. Since ac0d0db40 `createRouteDeps` resolves the
  // agent-plugin layout once, at boot, so the empty trees must be in place before it runs.
  await withEmptyAgentPluginsDir(() => withEmptySkillsDir(async () => {
    const routeDeps = createIsolatedRouteDeps();
    await routeDeps.identityReady;

    const base = buildBaseRole(routeDeps);
    const byok = await buildByokRole(routeDeps);

    // A base registry has no live-run consent owner. Both execution roots add the same loader; BYOK
    // also hosts the daemon-call attachment tools.
    assert.deepEqual([...byok.ids].sort(), [...base.ids, 'load_agent_plugin', ...SERVER_HOSTED_ATTACHMENT_TOOL_IDS].sort());
    assert.deepEqual(byok.publishContentTypes, base.publishContentTypes);
    assert.ok(byok.publishContentTypes.length > 0, "the publish-content type registry must not be empty — that is the f0cfd0c67 regression this pins from the other side");
    assert.deepEqual(byok.duplicateResources, base.duplicateResources);
  }));
});

test("the daemon construction seam and real BYOK root expose identical installed-skill, native-tool and resource sets", async () => {
  // Both roles are built under the SAME fixture — an empty Agent Plugins tree and one real installed
  // skill — so this proves BYOK now picks up the installed skill too (S1's fix), not merely that both
  // sides agree when neither has one. Building `byok` outside this wrapper (as before the fix, when
  // BYOK never read either tree at all) would have been harmless; after the fix it would silently
  // stop proving anything, since BYOK's own disk read would see no installed skill either.
  const { byok, byokOwnerIds, daemon } = await withEmptyAgentPluginsDir(() =>
    withOneInstalledSkill(async (routeDeps) => ({
      byok: await buildByokRole(routeDeps, await ownerDesktopView(routeDeps)),
      byokOwnerIds: await buildByokOwnerToolIds(routeDeps),
      daemon: await buildDaemonRole(routeDeps),
    }))
  );

  assert.ok(daemon.ids.has("skill_incident_response"), "daemon discovery must include the server-installed fixture skill");
  assert.ok(byok.ids.has("skill_incident_response"), "the real BYOK root must install the same fixture skill");
  assert.ok(daemon.ids.has('load_agent_plugin'), 'the daemon must expose on-demand plugin guidance');
  assert.ok(byok.ids.has('load_agent_plugin'), 'BYOK must expose the same loader');
  assert.ok(daemon.publishContentTypes.includes("post"), "daemon boot must install first-party publish content types");

  // The owner's view is BYOK's whole registry plus exactly the permanent deletes an owner chat inherits.
  assert.deepEqual([...byok.ids].filter((id) => !byok.unscopedIds!.has(id)).sort(), [...PERMANENT_DELETE_TOOL_IDS].sort());
  assert.deepEqual([...byok.unscopedIds!].filter((id) => !byok.ids.has(id)), [], "asking as the owner must not hide a registered tool");

  const missingFromDaemon = [...byok.ids].filter((id) => !daemon.ids.has(id));
  assert.deepEqual(missingFromDaemon.sort(), [], "BYOK must never expose a tool id the daemon does not also carry — that would mean the daemon is missing something BYOK has, the opposite of the documented gap");

  // The daemon asks as the owner, so its extras are measured against BYOK's owner discovery too.
  const extraOnDaemon = [...daemon.ids].filter((id) => !byokOwnerIds.has(id));
  assert.deepEqual(
    extraOnDaemon.sort(),
    [...KNOWN_DAEMON_ONLY_EXTRA_TOOL_IDS].sort(),
    "a NEW id present on the daemon but not BYOK that isn't in KNOWN_DAEMON_ONLY_EXTRA_TOOL_IDS is unreviewed drift — either wire it into createAssistantByokModule too, or add it to the allow-list with a reason"
  );

  // Both still boot through installFirstPartyToolContributors()/installFirstPartyPublishContentTypes()
  // — the daemon-only registrars above add tool ids, never publish-content types or duplicate
  // handlers, so these must still agree exactly.
  assert.deepEqual(daemon.publishContentTypes, byok.publishContentTypes);
  assert.deepEqual(daemon.duplicateResources, byok.duplicateResources);
});

test("BYOK's search_tools catalog finds an installed skill's tool once ready resolves — proving the catalog rebuild, not just the registry, picks it up", async () => {
  await withEmptyAgentPluginsDir(() =>
    withOneInstalledSkill(async (routeDeps) => {
      contributions.contributors.clear({});
      resetPublishContentContributorsForTests();
      resetDuplicateResourceHandlersForTests();
      const byok = createAssistantByokModule({ reporter: testToolReporter(), routeDeps }); // calls installFirstPartyToolContributors() itself
      await byok.toolSurface.ready;

      const result = await byok.toolSurface.executeTool(
        { principal: { id: "principal-process-root-parity" },
        run: { id: "run-process-root-parity" },
        call: { name: "search_tools", input: { query: "incident response runbook severity escalation" } } },
      );

      assert.notEqual(result.isError, true, `search_tools itself failed: ${result.content}`);
      const { content } = result;
      assert.ok(typeof content === "string", "search_tools answers with text content, not result blocks");
      const hits = JSON.parse(content) as ReadonlyArray<{ id: string }>;
      assert.ok(
        hits.some((hit) => hit.id === "skill_incident_response"),
        `expected "skill_incident_response" among search_tools hits, got: ${hits.map((hit) => hit.id).join(", ") || "(none)"}`,
      );
    }),
  );
});

test("BYOK's federation is a real, non-stubbed FederationRuntime that boots lazily — built but not started before any turn", async () => {
  await withEmptyAgentPluginsDir(() => withEmptySkillsDir(async () => {
    const routeDeps = createIsolatedRouteDeps();
    await routeDeps.identityReady;

    contributions.contributors.clear({});
    resetPublishContentContributorsForTests();
    resetDuplicateResourceHandlersForTests();
    const { toolSurface } = createAssistantByokModule({ reporter: testToolReporter(), routeDeps });

    // Proves federation is attached at all (S1-S6 above wired it into `createAdminCommandSurface` itself
    // — see that file's own header — not merely typed as optional and left `undefined` for every real
    // caller) without waiting on `toolSurface.ready` or `awaitFederation` first: this assertion is
    // ABOUT the state before either of those would start it.
    assert.ok(toolSurface.federation, "createAssistantByokModule's real surface must carry a federation runtime, not undefined");
    // Proves the boot pass is lazy, not eager: constructing the module (and therefore `createApp`)
    // must cost nothing beyond building the object — no connection, no subprocess, no I/O — until a
    // turn actually calls `awaitFederation`. An eager `start()` here (the daemon's own timing, wrongly
    // copied onto BYOK) would flip this to `true` before this assertion ever runs.
    assert.equal(toolSurface.federation?.started, false, "federation must not be started at construction — BYOK starts it lazily on the first turn, not at boot");
    // Keep fixture folders alive until the installed-extension read settles, after the lazy check.
    await toolSurface.ready;
  }));
});

// REGRESSION: fails if permissionMode is moved back into agentExecutor.run's first argument.
test("daemon dev mode passes bypass in the executor's options bag", async () => {
  const { default: ts } = await import("typescript");
  const { daemonFunction, evaluateDaemonExpression } = await import("../../../inbound/assistant/__tests__/helpers/daemon-source.js");
  // The launch call lives in the run-launch module's `executeRun`, and the permission resolver in
  // the scope runtime; each is read from its own direct declaration, never a nested lookalike.
  const launch = daemonFunction("executeRun");
  let runCall: import("typescript").CallExpression | undefined;
  function visit(node: import("typescript").Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(node.getSourceFile()) === "agentExecutor.run") runCall = node;
    ts.forEachChild(node, visit);
  }
  visit(launch);
  const permissionFunction = daemonFunction("resolvePermissionMode");
  assert.ok(runCall);
  assert.ok(permissionFunction.body);
  const env = {};
  // The daemon's own function delegates to the shared resolver (hardwiring audit #5); evaluate its
  // real body against that real resolver with an empty env, i.e. local mode.
  const { resolveAgentPermissionMode } = await import("#src/contracts/core/agent-permission-mode");
  const { assistantCliPermissions } = await import("@tovu/contracts/assistant-native-fallbacks");
  const { resolveNativeToolPolicy } = await import("@jini-ai/agent-runtime/native-tool-policy");
  const { getAgentDef } = await import("@jini-ai/agent-runtime");
  const nativeCapabilities = assistantCliPermissions({ enabled: false }).capabilities;
  const resolvePermissionMode = new Function("env", "resolveAgentPermissionMode", "resolveHostSignals", permissionFunction.body.getText(permissionFunction.getSourceFile()));
  const mode = resolvePermissionMode(env, resolveAgentPermissionMode, () => ({ hosted: false, nativeToolsRestricted: false, labels: [] }));
  assert.equal(mode, "bypass");
  // `executeRun` destructures these from its ports; the run's setting layers come from the real helper.
  const launchPorts = {
    agentExecutor: { run: async (required: Record<string, unknown>, optional: Record<string, unknown> = {}) => ({ required, optional }) },
    run: { id: "run-dev" }, sessionBinding: { agentId: "claude", sessionFields: {} },
    prompt: "Review a page", process: { env, cwd: () => "/tmp/dev-run" },
    routeDeps: { siteBinding: { dir: "/tmp/dev-site" } },
    resolvePermissionMode: () => mode,
    // 3f93c4618 made the runtime's pure policy owner authoritative for launch permission mode.
    policy: resolveNativeToolPolicy({ def: getAgentDef({ id: "claude" }) ?? {}, policy: { nativeCapabilities } }),
    resolveAssistantDisallowedTools: () => ["Bash"], subagentsEnabled: false,
    // This expression runs outside onStarted; supply the locked launch snapshot it closes over.
    // The launch environment is resolved before the call; this run adds no keys to it.
    environment: {},
    nativeToolAccess: false, nativeCapabilities, parityEnv: undefined, pickedFolder: undefined, env,
    resolveAssistantRunSettings: () => undefined, homedir: () => "/tmp/dev-home", existsSync: () => false,
    model: undefined, reasoning: undefined, attachmentRunFields: {}, filesystemAccess: "restricted",
    // Chrome/subagent preferences resolve before the run; OFF contributes no options here.
    runtimeLaunch: { guidance: "", runOptions: {} },
    // The launch closure now also reads the run's admitted Agent Plugin ids; none are admitted in this dev-mode run.
    pluginIds: [],
  };
  const runSettingFields = evaluateDaemonExpression<(ports: unknown) => Record<string, unknown>>(daemonFunction("runSettingFields"), { ASSISTANT_SETTING_SOURCES: [] });
  const captured = evaluateDaemonExpression<Promise<{ required: Record<string, unknown>; optional: Record<string, unknown> }>>(runCall, {
    ...launchPorts, ports: launchPorts, runSettingFields, argvPromptVariants: undefined,
  });
  const { required, optional } = await captured;
  assert.equal(Object.hasOwn(required, "permissionMode"), false);
  assert.equal(optional.permissionMode, "bypass");
  assert.deepEqual(optional.disallowedTools, ["Bash"]);
  assert.deepEqual(required, { runId: "run-dev", agentId: "claude", prompt: "Review a page", cwd: "/tmp/dev-site" });
});


// REGRESSION: fails if exitDaemon removes the pointer before registryPublication settles.
test("daemon termination signals stay registered throughout asynchronous disposal", async () => {
  const { daemonEntrySource } = await import("../../../inbound/assistant/__tests__/helpers/daemon-entry-source.js");
  const source = daemonEntrySource.getFullText();
  assert.ok(source.includes('process.on("SIGTERM", () => { void exitDaemon({ exitCode: 143 }); });'));
  assert.ok(source.includes('process.on("SIGINT", () => { void exitDaemon({ exitCode: 130 }); });'));
});

test("daemon shutdown waits for publication even when durability fails after rename", async (t) => {
  const { default: ts } = await import("typescript");
  const { daemonEntrySource: daemonSource } = await import("../../../inbound/assistant/__tests__/helpers/daemon-entry-source.js");
  const declaration = daemonSource.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "exitDaemon");
  assert.ok(declaration && ts.isFunctionDeclaration(declaration));
  const code = ts.transpileModule(declaration.getText(daemonSource), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  let rejectPublication!: (error: Error) => void;
  const publication = new Promise<void>((_resolve, reject) => { rejectPublication = reject; });
  const calls: string[] = [];
  const { closeWithinBound } = await import("@jini-ai/server/shutdown");
  const { afterSettled } = await import("@jini-ai/core/errors/idioms");
  const afterSettledSpy = t.mock.fn(({ promise }: { promise: PromiseLike<unknown> }, _optional = {}) => {
    assert.deepEqual(calls, ["store-closing", "store-closed"]);
    return afterSettled({ promise });
  });
  let releaseStore!: () => void;
  const storeClosed = new Promise<void>((resolve) => { releaseStore = resolve; });
  const exit = new Function("registryPublication", "daemonRegistry", "process", "console", "closeWithinBound", "scopes", "consoleLogger", "afterSettled",
    `let daemonExiting = false; const stopIdleMonitor = () => {}; const stopDaemonServing = async () => {}; ${code}; return exitDaemon;`)(
      publication,
      { removeIfCurrent: async ({ pid }: { pid: number }) => { calls.push(`remove:${pid}`); } },
      { pid: 123, exit: (code: number) => { calls.push(`exit:${code}`); } },
      { error: () => undefined },
      closeWithinBound,
      new Map([['site', Promise.resolve({ dispose: async () => { calls.push("store-closing"); await storeClosed; calls.push("store-closed"); } })]]),
      { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
      afterSettledSpy,
    );
  const first = exit({ exitCode: 143 });
  await exit({ exitCode: 130 });
  // Scope disposal now follows the asynchronous listener drain, before database cleanup.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["store-closing"], "a second signal must not duplicate cleanup or removal");
  releaseStore();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["store-closing", "store-closed"], "pointer removal must still wait for publication after the owned connections close");
  rejectPublication(new Error("directory fsync failed after rename"));
  await first;
  assert.equal(afterSettledSpy.mock.callCount(), 1);
  assert.equal(afterSettledSpy.mock.calls[0]!.arguments[0].promise, publication);
  assert.deepEqual(calls, ["store-closing", "store-closed", "remove:123", "exit:143"]);
});
