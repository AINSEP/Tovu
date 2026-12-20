import type { AgentToolDefinition } from "@jini-ai/core";
import type { VisitorToolsToolHostPolicy } from "@jini-ai/cms/settings/site/visitor-tools-registrations";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { toolMetadata } from "@jini-ai/core/tool-metadata/visitor-tools";
import { VISITOR_TOOLS_PERMISSION } from "../../contracts/site-assistant/visitor-tools.js";
import { VISITOR_TOOLS_HOST } from "./settings-write-policies.js";

/**
 * @file This host's visitor-tools assistant catalog (model-facing product copy) and the policy the
 * package's `contributeVisitorTools` (`@jini-ai/cms/settings/site/visitor-tools-registrations`) is
 * bound with once, at `server/runtime/composition/tool-catalog-manifest.ts`.
 */

/** Four category tools from the approved review; saved-request mutations stay deferred to T4. */
export const visitorToolsAgentCatalog: AgentToolDefinition[] = [
  { name: "visitor_tools_list", sideEffects: "none", authorization: { permission: VISITOR_TOOLS_PERMISSION },
    description:
      "List this site's visitor-eligible built-in, plugin, and created tools along with their modes, limits, and availability.\n" +
      "Use when: checking what actions anonymous visitors can perform in public chat or reading the latest revisionSeq and valid toolIds before calling visitor_tool_configure.\n" +
      "Don't use when: changing a visitor tool's mode or limits (use visitor_tool_configure instead) or managing admin assistant tools (unknown or unreviewed admin tools cannot be enabled for visitors).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { revisionSeq, defaults: { perIpPerHour, perSitePerDay }, callsPerTurn, policyState?, tools: [{ id, source, sourceRevision, title, description, effect, availability, mode, limits, publication? }] }; pass revisionSeq as expectedRevisionSeq and a listed id as toolId to visitor_tool_configure.\n" +
      "Side effects: None; read-only lookup of the visitor-eligible catalog and stored workspace visitor-tools policy.\n" +
      "Fails when: throws ToolInputError if unexpected arguments are passed or visitor-tools management is unavailable, throws ForbiddenError when lacking visitor-tools.manage permission, and propagates storage/catalog errors (a corrupted stored policy returns policyState: 'invalid' with tools reported as mode 'off').\n" +
      'Keywords: visitor tools, public chatbot permissions, anonymous chat limits. Example requests: "What tools can website visitors use in chat?"; "Show the current modes and rate limits for visitor chat tools".',
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "visitor_tool_configure", sideEffects: "mutates-durable-state", authorization: { permission: VISITOR_TOOLS_PERMISSION },
    description:
      "Change a visitor tool's mode (auto, ask, or off) and/or rate limits using optimistic concurrency control.\n" +
      "Use when: enabling, disabling, or adjusting per-IP/per-site rate limits for one listed visitor tool or all currently available tools ('site') after reading revisionSeq from visitor_tools_list.\n" +
      "Don't use when: reading current visitor tool settings and revisionSeq first (use visitor_tools_list instead) or creating/permanently deleting saved-request tools (reserved for T4 in visitor_tool_save and visitor_tool_delete).\n" +
      "Arguments: toolId (required id from visitor_tools_list, or 'site' for all currently available tools), expectedRevisionSeq (required revisionSeq integer from the latest visitor_tools_list), optional mode ('auto', 'ask', or 'off'; ask is stored but does not execute until T3), and optional limits ({ perIpPerHour?, perSitePerDay? } as positive safe integers); supply at least one of mode or limits. When policyState is 'invalid', only { toolId: 'site', expectedRevisionSeq, mode: 'off' } without limits is accepted to reset it.\n" +
      "Returns: The complete updated view ({ revisionSeq, defaults, callsPerTurn, tools }) matching visitor_tools_list; or { changed: false, code: 'VISITOR_TOOLS_REVISION_CONFLICT', reload: true, note } on stale revision/source drift; or { changed: false, cancelled: true } if the human cancels confirmation.\n" +
      "Side effects: Persists the updated visitor-tools policy in workspace settings. Switching off, reducing exposure (including auto to ask), resetting an invalid policy to site off, or changing built-in public read modes runs directly; increasing mode rank (off < ask < auto) on plugin/created or non-read tools, or raising limits above defaults, requires a fresh human confirmation card every time (never remembered).\n" +
      "Fails when: throws ToolInputError for unknown/invalid fields, missing mode and limits, invalid limits, unlisted/unavailable toolId, non-reset edits while policyState is 'invalid', exceeding 128 configured tools, missing confirmation channel (VISITOR_TOOLS_NO_CONFIRMATION_CHANNEL), or unavailable management service; throws ForbiddenError when lacking visitor-tools.manage; returns code VISITOR_TOOLS_REVISION_CONFLICT when revisionSeq or tool sources changed (re-run visitor_tools_list and retry).\n" +
      'Keywords: configure visitor tool, public chat rate limits, disable visitor tool. Example requests: "Turn off visitor search in public chat"; "Set visitor tools to ask before running and lower their daily limit".',
    inputExample: { toolId: "search_published_entries", expectedRevisionSeq: 4, mode: "off" },
    inputSchema: { type: "object", additionalProperties: false, required: ["toolId", "expectedRevisionSeq"], properties: {
      toolId: { type: "string", pattern: "^[a-z][a-z0-9_]{0,127}$" }, expectedRevisionSeq: { type: "integer", minimum: 0 },
      mode: { type: "string", enum: ["auto", "ask", "off"] },
      limits: { type: "object", additionalProperties: false, minProperties: 1, properties: {
        perIpPerHour: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        perSitePerDay: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      } },
    } } },
  { name: "visitor_tool_save", sideEffects: "none", authorization: { permission: VISITOR_TOOLS_PERMISSION },
    description:
      "Placeholder reserved for T4 to create or update declarative saved-request visitor tools (unavailable in this phase).\n" +
      "Use when: checking or informing the caller that creating or updating custom declarative saved-request visitor tools is not yet available in this phase.\n" +
      "Don't use when: changing modes or limits of existing visitor tools (use visitor_tool_configure instead) or listing currently available visitor tools (use visitor_tools_list instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { available: false, code: 'VISITOR_TOOLS_T4_REQUIRED' }.\n" +
      "Side effects: None; writes nothing and modifies no visitor-tool settings.\n" +
      "Fails when: always returns { available: false, code: 'VISITOR_TOOLS_T4_REQUIRED' } because saved-request visitor tool authoring is deferred to T4; throws ToolInputError if unexpected arguments are passed or visitor-tools management is unavailable; throws ForbiddenError when lacking visitor-tools.manage permission.\n" +
      'Keywords: create visitor tool, save custom visitor tool, saved request tool. Example requests: "Create a new custom API tool for website visitors"; "Add a saved-request tool to the public chat assistant".',
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "visitor_tool_delete", sideEffects: "none", authorization: { permission: VISITOR_TOOLS_PERMISSION },
    description:
      "Placeholder reserved for T4 to permanently delete created visitor tools (unavailable in this phase).\n" +
      "Use when: checking or informing the caller that permanently deleting a created visitor tool is not yet available in this phase (T4 will require permanent-delete confirmation).\n" +
      "Don't use when: turning off or disabling an existing visitor tool today (use visitor_tool_configure with mode 'off' instead) or listing visitor tools (use visitor_tools_list instead).\n" +
      "Arguments: toolId (required non-empty string identifying the created visitor tool to delete).\n" +
      "Returns: { available: false, code: 'VISITOR_TOOLS_T4_REQUIRED' }.\n" +
      "Side effects: None; deletes nothing and modifies no visitor-tool settings.\n" +
      "Fails when: always returns { available: false, code: 'VISITOR_TOOLS_T4_REQUIRED' } because permanent deletion is deferred to T4; throws ToolInputError if toolId is missing/blank/non-string, unknown fields are passed, or visitor-tools management is unavailable; throws ForbiddenError when lacking visitor-tools.manage permission.\n" +
      'Keywords: delete visitor tool, remove custom visitor tool, erase public chat tool. Example requests: "Permanently delete a custom visitor chat tool"; "Remove a created saved-request tool from visitor chat".',
    inputExample: { toolId: "public_events_lookup" },
    inputSchema: { type: "object", additionalProperties: false, required: ["toolId"], properties: { toolId: { type: "string", minLength: 1 } } } },
];

/** The host's catalog, metadata, approval-card engine and policy contract for the four visitor-tools tools. */
export const VISITOR_TOOLS_TOOL_HOST_POLICY: VisitorToolsToolHostPolicy = {
  catalog: visitorToolsAgentCatalog, catalogModule: "features/settings/visitor-tools-agent-tools.ts", toolMetadata,
  approvalToolHandler,
  visitorTools: VISITOR_TOOLS_HOST,
};
