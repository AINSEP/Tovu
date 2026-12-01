/** Whole-surface risk checks belong to contract tests, while each live domain checks its own map. */
import { assertToolIsWirable, mergeDerivedRiskMaps, type AgentToolDefinition } from "@jini-ai/core";
import type { AssistantToolContributions } from "../../tool-registrations.js";
import { toolGapsDerivedRisk } from "../../tool-gaps-tool.js";
import { demoChoicesDerivedRisk } from "../../demo-choices-tool.js";
import { demoA2uiDerivedRisk } from "../../demo-a2ui-tool.js";
import { demoImageDerivedRisk } from "../../demo-image-tool.js";
import { renderUiDerivedRisk } from "../../render-ui-tool.js";
import { componentCatalogDerivedRisk } from "../../component-catalog-tool.js";
import { askChoiceDerivedRisk } from "../../ask-choice-tool.js";
import { externalMcpReauthDerivedRisk } from "../../external-mcp-reauth-tool.js";
import { adminScreenLinkDerivedRisk } from "../../admin-screen-link-tool.js";

const assistantSlices = [
  { domain: "tool-gaps", risk: toolGapsDerivedRisk },
  { domain: "demo-choices", risk: demoChoicesDerivedRisk },
  { domain: "demo-a2ui", risk: demoA2uiDerivedRisk },
  { domain: "demo-image", risk: demoImageDerivedRisk },
  { domain: "render-ui", risk: renderUiDerivedRisk },
  { domain: "component-catalog", risk: componentCatalogDerivedRisk },
  { domain: "ask-choice", risk: askChoiceDerivedRisk },
  { domain: "external-mcp-reauth", risk: externalMcpReauthDerivedRisk },
  { domain: "admin-screen-link", risk: adminScreenLinkDerivedRisk },
];

export function assertRiskMetadataIsWirable(
  { toolId, catalogEntry }: { toolId: string; catalogEntry: AgentToolDefinition },
  { contributions }: { contributions?: AssistantToolContributions } = {},
): void {
  const slices = [...assistantSlices, ...(contributions?.contributors.list({}) ?? []),
    ...(contributions?.derivedContributors.list({}) ?? [])];
  assertToolIsWirable({ toolId, catalogEntry, derivedRisk: mergeDerivedRiskMaps({ slices }) });
}
