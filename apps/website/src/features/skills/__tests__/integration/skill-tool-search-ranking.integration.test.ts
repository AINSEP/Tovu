import { withExtensionApprovalPolicy } from "../../../../assistant/assistant-tool-approval-policy.js";
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { skillAuthorText } from "../helpers/skill-description.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createToolRegistry } from "@jini-ai/core";

import { registerInstalledSkillTools } from "@jini-ai/agentic/skills/site/tool-registrations";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { buildToolCatalogQuery } from "#src/assistant/tool-catalog-query";

import { installFirstPartyToolContributors } from "#src/server/runtime/composition/tool-catalog-manifest";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

/**
 * @file Does a realistic operator query, run against the REAL ~150-tool catalog PLUS one installed
 * standalone skill's tool, still surface it via plain `search_tools`? Mirrors
 * `agent-plugins/__tests__/integration/agent-plugin-tool-search-ranking.integration.test.ts`'s own
 * crux test, adapted for the standalone-skill tool (`skill_<name>`, one skill per tool, no combined
 * multi-skill description) rather than the collapsed one-tool-per-plugin design.
 *
 * Builds the real production tool surface exactly the way `agent-daemon-server.ts` does
 * (`installFirstPartyToolContributors()` + `buildAssistantToolRegistrations(createRouteDeps())`),
 * then additionally registers this feature's `skill_incident_response` tool for a real installed
 * skill (the same `incident-response` fixture this feature ships at
 * `<site>/skills/ws/workspace-local/incident-response/`, content reproduced literally below rather
 * than read off disk so this test does not depend on that fixture staying present) into the SAME
 * registry before seeding `buildToolCatalogQuery` — so ranking is measured against genuine
 * competition, not an isolated toy catalog.
 *
 * This file does not tune queries to force a pass. Where it asserts a hard pass/fail, that reflects
 * what was actually observed while writing it — logged honestly via `logHits` even where a query
 * misses, per this feature's own instruction not to hide a bad result.
 */

// Reproduced from `<site>/skills/ws/workspace-local/incident-response/SKILL.md` (installed 2026-08-24
// from the AI-Dev-Shop reference skill set) — real frontmatter, real body, not a synthetic stand-in.
const INCIDENT_RESPONSE_SKILL_MD = `---
name: incident-response
version: 1.0.0
last_updated: 2026-03-13
description: Use when handling production incidents, defining severity and escalation, writing runbooks, or facilitating blameless post-mortems and SLO-driven follow-up.
---

# Skill: Incident Response

Use this for production outages, degraded services, rollback decisions, runbooks, and post-mortems.

## Trigger

- A production outage, degraded dependency, or data integrity concern is in progress
- You need a severity classification and escalation path
- A deployment or infrastructure change requires rollback/runbook planning
- A team needs a blameless post-mortem within 24-48 hours
- You are defining service-level objectives, alert burn rates, or on-call readiness

## Rules

- Classify severity before deep investigation. Severity drives cadence and escalation.
- Assign explicit roles: Incident Commander, Technical Lead, Communications Lead, Scribe.
- Timebox investigation branches. If a path is not confirming quickly, pivot.
- Prefer reversible actions first: rollback, disable, fail over, scale, rate limit.
- During active response, communicate on a fixed cadence even when status is unchanged.
- Post-mortems are blameless and system-focused. Do not write "who caused it."

## Workflow

1. Classify impact and severity.
2. Declare incident record, owners, and update cadence.
3. Confirm symptoms, blast radius, recent changes, and dependencies.
4. Work one hypothesis at a time and choose the fastest safe mitigation.
5. Verify recovery with service metrics, error rates, latency, and customer-visible checks.
6. Publish post-mortem and feed learnings back into runbooks, alerts, and SLOs.

## References

- Severity, SLOs, and error budgets: \`references/slo-sli-framework.md\`
- Post-mortem structure: \`references/postmortem-template.md\`
- Stakeholder updates and cadence: \`references/stakeholder-communication.md\`
`;

async function withSkillsDir<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "tovu-skills-tool-search-ranking-test-"));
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

async function installIncidentResponseSkill(skillsDir: string, workspaceId: string): Promise<void> {
  const skillDir = path.join(skillsDir, "ws", workspaceId, "incident-response");
  await mkdir(skillDir, { recursive: true });
  await writeFile(path.join(skillDir, "SKILL.md"), INCIDENT_RESPONSE_SKILL_MD, "utf8");
}

/** Builds the real production surface, WITHOUT the skill tool — the "before" side of the
 *  freed-up-slots comparison, mirroring the agent-plugin ranking test's own helper. */
async function buildRealNativeOnlySurface() {
  contributions.contributors.clear({});
  installFirstPartyToolContributors({ contributions });
  const routeDeps = createRouteDeps();
  await routeDeps.identityReady;

  const registry = createToolRegistry({});
  for (const registration of buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps }), { surfaces: undefined, options: { contributions } })) registry.register(registration);

  const catalog = buildToolCatalogQuery(registry);
  return { registry, catalog };
}

async function buildRealSurfaceWithSkillTool(skillsDir: string) {
  contributions.contributors.clear({});
  installFirstPartyToolContributors({ contributions });
  const routeDeps = createRouteDeps();
  await routeDeps.identityReady;

  await installIncidentResponseSkill(skillsDir, routeDeps.workspaceId);

  const registry = createToolRegistry({});
  for (const registration of buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps }), { surfaces: undefined, options: { contributions } })) registry.register(registration);
  await registerInstalledSkillTools({ registry, ctx: { ...testSiteLayoutContext({ workspaceId: routeDeps.workspaceId }), withExtensionApprovalPolicy } });

  const catalog = buildToolCatalogQuery(registry);
  return { registry, catalog };
}

/** Logs the full ranked hit list for a query — the actual evidence, not just a pass/fail bit. */
function logHits(query: string, hits: readonly { id: string; score: number }[]): void {
  console.log(`\n[skill-tool-search-ranking] query="${query}" (top ${hits.length}):`);
  hits.forEach((hit, index) => console.log(`  ${index + 1}. ${hit.id}  (score ${hit.score.toFixed(3)})`));
}

test("the skill tool IS present in registry.list({}) and describable by exact id — installing one skill adds exactly +1 to the real catalog size", async () => {
  await withSkillsDir(async () => {
    const skillsDir = process.env.TOVU_SKILLS_DIR as string;
    const { registry: nativeOnly } = await buildRealNativeOnlySurface();
    const { registry, catalog } = await buildRealSurfaceWithSkillTool(skillsDir);

    assert.equal(registry.has({ toolId: "skill_incident_response" }), true);
    assert.equal(
      registry.list({}).length,
      nativeOnly.list({}).length + 1,
      "one installed skill must add exactly ONE tool to the real catalog",
    );

    const described = catalog.describe({ id: "skill_incident_response" });
    assert.ok(described, "skill_incident_response must be describable via the real FTS-backed catalog");
    assert.equal(described.id, "skill_incident_response");
    assert.equal(described.source, "skill");
    // Jini 0.7.4x quotes the frontmatter text verbatim inside its sectioned skill description.
    assert.equal(skillAuthorText(described.description, "incident-response"), "Use when handling production incidents, defining severity and escalation, writing runbooks, or facilitating blameless post-mortems and SLO-driven follow-up.");
    // a8bd03a3d added the optional supporting-file input to skill tools.
    const { properties, ...inputSchema } = described.inputSchema as { properties: Record<string, { type: string }> };
    assert.deepEqual(inputSchema, { type: "object", additionalProperties: false, required: [] });
    assert.deepEqual(Object.keys(properties), ["file"]);
    assert.equal(properties.file.type, "string");
  });
});

test("CRUX: realistic operator queries against the full real catalog (~150 native tools + 1 skill tool) — reports actual ranks, does not tune to force a pass", async () => {
  await withSkillsDir(async () => {
    const skillsDir = process.env.TOVU_SKILLS_DIR as string;
    const { catalog } = await buildRealSurfaceWithSkillTool(skillsDir);

    // Phrasings an operator might plausibly type, drawn directly from the skill's own frontmatter
    // description and trigger list — not hand-picked to be favorable.
    const queries = [
      "production incident response",
      "we have an outage, what do we do",
      "blameless post-mortem",
      "severity classification and escalation",
      "on-call runbook",
      "define an SLO",
      "rollback a bad deployment",
    ];

    const SKILL_TOOL_ID = "skill_incident_response";

    let everyQueryRankedTop3 = true;
    for (const query of queries) {
      const hits = catalog.search({ query }, { limit: 10 });
      logHits(query, hits);
      const rank = hits.findIndex((hit) => hit.id === SKILL_TOOL_ID);
      if (rank === -1 || rank > 2) everyQueryRankedTop3 = false;
      // These three name capabilities explicitly promised in the installed skill's description.
      // Conversational phrasings with vocabulary absent from that contract remain diagnostic.
      if (["production incident response", "blameless post-mortem", "severity classification and escalation"].includes(query)) {
        assert.ok(rank >= 0 && rank < 3, `${query}: the described capability must rank in the top 3 (got ${rank < 0 ? "missing" : rank + 1})`);
      }
    }
    console.log(`\n[skill-tool-search-ranking] skill tool ranked top-3 for every query: ${everyQueryRankedTop3}`);

    // Preserve the broad discoverability check alongside the explicit capability ranks above:
    // top 10 is the window a model actually sees from `search_tools`.
    const anyQueryFoundItInTop10 = queries.some((query) => catalog.search({ query }, { limit: 10 }).some((hit) => hit.id === SKILL_TOOL_ID));
    assert.ok(
      anyQueryFoundItInTop10,
      "no realistic operator query surfaced the skill tool in the top 10 — see the console output above for every query's actual ranked hits",
    );
  });
});
