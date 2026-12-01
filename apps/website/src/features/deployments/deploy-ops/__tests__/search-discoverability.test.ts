import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { ALL_CHAT_DELETE_TOOLS } from "../../../../assistant/permanent-delete-tool-gate.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "@jini-ai/core";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createToolRegistry } from "@jini-ai/core";
import { createRouteDeps } from "../../../../server/runtime/composition/app.js";
import { installFirstPartyToolContributors } from "../../../../server/runtime/composition/tool-catalog-manifest.js";

import { buildAssistantToolRegistrations } from "../../../../assistant/tool-registrations.js";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { buildToolCatalogQuery } from "../../../../assistant/tool-catalog-query.js";
import { nativeToolMetadata } from "../../../../contracts/core/tool-metadata/index.js";
import { KNOWN_GAPS } from "#src/assistant/__tests__/fixtures/tool-search-known-gaps";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor<ReturnType<typeof toAssistantRegistryDeps>, AssistantSurfaceDeps> }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor<ReturnType<typeof toAssistantRegistryDeps>, AssistantSurfaceDeps> }) => contribution.domain }),
};
test("deploy ops owner phrasings rank in the top three of the real full catalog", async () => {
  contributions.contributors.clear({}); installFirstPartyToolContributors({ contributions });
  const deps = createRouteDeps(); await deps.identityReady;
  const registry = createToolRegistry({});
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions, permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS } });
  for (const registration of registrations) registry.register(registration);
  const catalog = buildToolCatalogQuery(registry);
  const unset = registry.list({}).find(tool => tool.id === "deployment_ops_unset_secret")!;
  assert.ok(unset.description);
  assert.ok(unset.description.includes("remove it in the provider console; Tovu has no admin screen for this operation."));
  const offRegistry = createToolRegistry({});
  for (const registration of buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } })) offRegistry.register(registration);
  const offCatalog = buildToolCatalogQuery(offRegistry);
  for (const id of ALL_CHAT_DELETE_TOOLS.allowedToolIds) assert.equal(offCatalog.describe({ id }), null, `${id} must be hidden by default`);

  for (const id of ["deployment_ops_status", "deployment_ops_logs", "deployment_ops_wait", "deployment_ops_list_targets", "deployment_ops_deploy", "deployment_ops_list_secrets", "deployment_ops_set_secret", "deployment_ops_unset_secret"]) {
    assert.equal((nativeToolMetadata.queries[id] ?? []).length >= 4, true, `missing questions for ${id}`);
    for (const query of nativeToolMetadata.queries[id]!) assert.equal(catalog.search({ query }, { limit: 3 }).some(hit => hit.id === id), true, `${id}: ${query}: ${JSON.stringify(catalog.search({ query }, { limit: 3 }).map(h => h.id))}`);
  }
  const hits = catalog.search({ query: "is my hosted app up" }, { limit: 100 }).map(h => h.id);
  assert.equal(hits.includes("deployment_ops_status"), true);
  const withoutOps = createToolRegistry({});
  for (const registration of registrations) if (!registration.descriptor.id.startsWith("deployment_ops_")) withoutOps.register(registration);
  const baseline = buildToolCatalogQuery(withoutOps);
  const requests = JSON.parse(readFileSync(path.resolve("apps/website/src/assistant/__tests__/fixtures/tool-search-operator-requests.json"), "utf8")) as Array<{ id: string; query: string; expect: string[] }>;
  const regressions: string[] = [];
  for (const request of requests) {
    if (KNOWN_GAPS.has(request.id)) continue;
    const previouslyFound = baseline.search({ query: request.query }, { limit: 3 }).some(h => request.expect.includes(h.id));
    const currentHits = catalog.search({ query: request.query }, { limit: 4 });
    const nowFound = currentHits.slice(0, 3).some(h => request.expect.includes(h.id));
    if (previouslyFound && !nowFound) {
      regressions.push(`${request.id}: ${currentHits.map(h => `${h.id} (${h.score})`).join(", ")}`);
    }
  }
  assert.deepEqual(regressions, [], "new deploy ops registrations must not displace existing operator requests");
  const raw = hits.indexOf("custom_credential_make_request");
  assert.equal(raw === -1 || hits.indexOf("deployment_ops_status") < raw, true, hits.join(", "));
});
