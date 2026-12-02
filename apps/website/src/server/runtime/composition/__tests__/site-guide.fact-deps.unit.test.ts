import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FIELD_TYPES } from "@jini-ai/cms/forms";
import { WIDGET_TYPE_REGISTRATIONS } from "@jini-ai/cms/widgets";
import { EMBED_MARKER_TARGET_KEYS, FEATURED_IMAGE_MARKER_TYPE } from "@jini-ai/cms/widgets/markers";
import { ToolInputError } from "@jini-ai/core";
import { resolveThemeLayout } from "@jini-ai/cms/themes/layout";
import { siteGuideFactDeps } from "../site-guide.js";

/** The site guide's fact ports, exercised without a guide engine: registries are projected by key,
 * and the agent-plugin inventory is field-projected with activation mapped to enabled/disabled/unknown. */

type Plugin = { pluginId: string; id?: string; displayName?: string; version?: string; description?: string; provides?: string[]; maturity?: 'untested' | 'soon' };

function harness(installed: Plugin[], verdicts: Record<string, string>) {
  const reads: string[] = [];
  const lifecycle = {
    listInstalledPlugins: async ({ workspaceRoot }: { workspaceRoot: string }) => { reads.push(`list:${workspaceRoot}`); return installed; },
    readBundledAgentPluginDigests: async ({ workspaceRoot }: { workspaceRoot: string }) => { reads.push(`digests:${workspaceRoot}`); return "digests"; },
    preferBundledAgentPluginDigests: (plugins: Plugin[], digests: string) => { reads.push(`prefer:${digests}`); return plugins; },
    resolveAgentPluginActivation: async ({ workspaceRoot, pluginId }: { workspaceRoot: string; pluginId: string }) => {
      reads.push(`activation:${workspaceRoot}:${pluginId}`);
      return { verdict: verdicts[pluginId] };
    },
  };
  const deps = {
    workspaceId: "ws-1",
    marker: "site-own-dep",
    agentPluginLayout: { forWorkspace: ({ workspaceId }: { workspaceId: string }) => ({ root: `/plugins/${workspaceId}` }) },
  };
  return { reads, facts: siteGuideFactDeps({ deps: deps as never, lifecycle: lifecycle as never }, {
    readIdentity: async ({ plugin }) => ({ id: plugin.pluginId, keywords: [], provides: [], warnings: [], maturity: installed.find(item => item.pluginId === plugin.pluginId)?.maturity }),
  }) as ReturnType<typeof siteGuideFactDeps> & { marker: string } };
}

test("site-guide plugin facts preserve both maturity flags and omit normal maturity", async () => {
  const { facts } = harness([{ pluginId: 'a', maturity: 'untested' }, { pluginId: 'b', maturity: 'soon' }, { pluginId: 'c' }], { a: 'active', b: 'inactive', c: 'active' });
  const plugins = await facts.readAgentPlugins();
  assert.equal(plugins[0]?.maturity, 'untested');
  assert.equal(plugins[1]?.maturity, 'soon');
  assert.equal(Object.hasOwn(plugins[2]!, 'maturity'), false);
});

test("registry projections list type keys, field types, unique markers and both theme layouts; membership state is unknown", async () => {
  const { facts } = harness([], {});
  assert.equal(facts.marker, "site-own-dep");
  assert.deepEqual(facts.listWidgetTypes(), Object.values(WIDGET_TYPE_REGISTRATIONS).map((item) => item.typeKey));
  assert.deepEqual(facts.listFormFieldTypes(), [...FIELD_TYPES]);
  const markers = facts.listMarkers();
  assert.deepEqual(new Set(markers), new Set([...Object.keys(EMBED_MARKER_TARGET_KEYS), FEATURED_IMAGE_MARKER_TYPE]));
  assert.equal(new Set(markers).size, markers.length);
  assert.deepEqual(facts.listLayouts(), [resolveThemeLayout({}).pagesDir, resolveThemeLayout({}, { apiVersion: 2 }).pagesDir]);
  assert.equal(await facts.readMembersEnabled(), null);
});

test("agent-plugin inventory is field-projected; an undetermined activation is unknown, not disabled", async () => {
  const { facts, reads } = harness([
    { pluginId: "p-active", id: "id-a", displayName: "Active", version: "1.2.0" },
    { pluginId: "p-off", description: "Sends email and manages domains", provides: ["outbound-mail"] },
    { pluginId: "p-unknown" },
  ], { "p-active": "active", "p-off": "inactive", "p-unknown": "undetermined" });
  assert.deepEqual(await facts.readAgentPlugins(), [
    { id: "id-a", name: "Active", version: "1.2.0", enabled: true, pluginId: "p-active", description: null, provides: [] },
    { id: "p-off", name: "p-off", version: null, enabled: false, pluginId: "p-off", description: "Sends email and manages domains", provides: ["outbound-mail"] },
    { id: "p-unknown", name: "p-unknown", version: null, enabled: null, pluginId: "p-unknown", description: null, provides: [] },
  ]);
  assert.deepEqual(reads.slice(0, 3), ["list:/plugins/ws-1", "digests:/plugins/ws-1", "prefer:digests"]);
});

test("an agent-plugin inventory above the 256-record read limit is refused before any activation read", async () => {
  const many = Array.from({ length: 257 }, (_, index) => ({ pluginId: `p-${index}` }));
  const { facts, reads } = harness(many, {});
  await assert.rejects(facts.readAgentPlugins(), (error: unknown) => error instanceof ToolInputError && /exceeds the 256-record read limit/.test((error as Error).message));
  assert.equal(reads.some((read) => read.startsWith("activation:")), false);
});

test("exactly 256 installed agent plugins remain readable, including the last plugin's activation", async () => {
  const installed = Array.from({ length: 256 }, (_, index) => ({ pluginId: `boundary-${index}` }));
  const { facts, reads } = harness(installed, { "boundary-255": "active" });
  const plugins = await facts.readAgentPlugins();
  assert.equal(plugins.length, 256);
  assert.deepEqual(plugins.find(plugin => plugin.pluginId === "boundary-255"), {
    id: "boundary-255", name: "boundary-255", version: null, enabled: true,
    pluginId: "boundary-255", description: null, provides: [],
  });
  assert.deepEqual(reads.filter(read => read.startsWith("activation:")),
    installed.map(plugin => `activation:/plugins/ws-1:${plugin.pluginId}`));
});

test("the default guide identity reader preserves legacy plugin maturity under Tovu's compatibility policy", async t => {
  const root = await mkdtemp(join(tmpdir(), "guide-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "plugin.json"), JSON.stringify({ name: "legacy-guide", version: "1.0.0",
    extensions: { tovu: { id: "example/legacy-guide", maturity: "soon" } } }));
  t.mock.method(console, "warn", () => {});
  const plugin = { pluginId: "legacy-guide", packageRoot: root };
  const lifecycle = {
    listInstalledPlugins: async () => [plugin],
    readBundledAgentPluginDigests: async () => [],
    preferBundledAgentPluginDigests: (installed: typeof plugin[]) => installed,
    resolveAgentPluginActivation: async () => ({ verdict: "inactive" }),
  };
  type Required = Parameters<typeof siteGuideFactDeps>[0];
  const facts = siteGuideFactDeps({ deps: { workspaceId: "ws-legacy",
    agentPluginLayout: { forWorkspace: () => ({ root }) } }, lifecycle } as unknown as Required);
  assert.deepEqual(await facts.readAgentPlugins(), [{ id: "legacy-guide", name: "legacy-guide", version: null,
    enabled: false, maturity: "soon", pluginId: "legacy-guide", description: null, provides: [] }]);
});
