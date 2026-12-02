import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createContributionRegistry, type DerivedToolContributor, type ToolContributor } from "@jini-ai/core";
import type { PluginHostPort } from "@jini-ai/core/contracts/headless/plugin-host";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { PluginsToolDeps } from "#src/features/plugin-runtime/tool-registrations";
import type { TovuPluginHostDeps } from "../plugin-host.js";

const created: TovuPluginHostDeps[] = [];
const built: PluginsToolDeps[] = [];
const fallbackHost = {} as PluginHostPort;
const hostModule = await import("../plugin-host.js");
mock.module(new URL("../plugin-host.js", import.meta.url).href, { namedExports: { ...hostModule,
  createTovuPluginHost: ({ deps }: { deps: TovuPluginHostDeps }) => { created.push(deps); return fallbackHost; },
} });
const toolsModule = await import("#src/features/plugin-runtime/tool-registrations");
// Record the manifest's dependency bag without invoking unrelated plugin lifecycle operations.
mock.module(new URL("../../../../features/plugin-runtime/tool-registrations.js", import.meta.url).href, { namedExports: { ...toolsModule,
  contributePluginsTools: () => ({ domain: "plugins", risk: new Map(), build: (deps: PluginsToolDeps) => { built.push(deps); return []; } }),
} });
const { installFirstPartyToolContributors } = await import("../tool-catalog-manifest.js");

test("the manifest creates a fallback plugin host only when the dependency bag carries none", async () => {
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  const contributor = contributions.contributors.list({}).find(entry => entry.domain === "plugins");
  assert.ok(contributor);
  let notifications = 0;
  const deps = { workspaceId: "site", mcp: {}, notifyRosterChanged: async () => { notifications++; } } as unknown as AssistantToolRegistryDeps;
  contributor.build(deps, {} as AssistantSurfaceDeps);
  assert.equal(created.length, 1);
  assert.equal(created[0].workspaceId, deps.workspaceId);
  assert.equal(built[0].pluginHost, fallbackHost);
  await created[0].mcp.notifyRosterChanged({}, {});
  assert.equal(notifications, 1);
  const boundHost = {} as PluginHostPort;
  contributor.build({ ...deps, pluginHost: boundHost }, {} as AssistantSurfaceDeps);
  assert.equal(created.length, 1, "a bound host bypasses fallback construction");
  assert.equal(built[1].pluginHost, boundHost);
});
