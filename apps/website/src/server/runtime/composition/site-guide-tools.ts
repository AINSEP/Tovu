import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import { siteGuideToolMetadata as toolMetadata } from "#src/contracts/core/tool-metadata/index";
import type { ToolContributor } from "@jini-ai/core";
import { createTovuSiteGuide, type TovuSiteGuideDeps } from "./site-guide.js";
import type { SiteGuideEngine } from "#src/features/site-guide/index";

export const SITE_GUIDE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["operation"],
  properties: {
    operation: { type: "string", enum: ["overview", "explain", "search"], description: "overview lists topics; explain describes one topic; search finds visible topics by text." },
    // Plain string so Gemini accepts it: `items` on a string field 400s the whole request.
    topic: { type: "string", aliases: ["query"], minLength: 1, maxLength: 200,
      description: "For explain: one topic id from overview. To explain several topics, send a separate site_guide call per topic. For search: words to find in topic ids, titles and summaries. query is an alias." },
  },
} as const;
/** What the host accepts, never published to a provider: a stray topic array must reach
 * normalizeGuideInput, whose correction names the one-call-per-topic fix. Against the published
 * string type, core refuses it first with a generic message. */
const SITE_GUIDE_INVOCATION_SCHEMA = {
  ...SITE_GUIDE_SCHEMA,
  properties: { ...SITE_GUIDE_SCHEMA.properties, topic: { ...SITE_GUIDE_SCHEMA.properties.topic, type: ["string", "array"],
    minItems: 1, maxItems: 1, items: { type: "string", minLength: 1, maxLength: 200 } } },
} as const;
/** The site_guide schema offered to site VISITORS. Visitor chat sends tool schemas straight to the
 * site's model provider, and Gemini accepts one `type` per field, `items` only on arrays and no
 * custom keywords; SITE_GUIDE_SCHEMA's string-or-array `topic` (+ `aliases`) made Gemini reject every
 * visitor request (tovu.dev, 2026-11-03). Visitors only ever need one topic id or search text. */
export const VISITOR_SITE_GUIDE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["operation"],
  properties: {
    operation: SITE_GUIDE_SCHEMA.properties.operation,
    topic: { type: "string", minLength: 1, maxLength: 200,
      description: "For explain: one topic id from overview. For search: words to find in topic ids, titles and summaries." },
  },
} as const;
export const catalog = indexCatalogById({ catalog: [{
  name: "site_guide",
  description:
    "Read Tovu's built-in permission-filtered site guide for an overview of site capabilities, keyword topic search, or a detailed topic explanation.\n" +
    "Use when: explaining how this site's features work, learning live site facts and recommended workflows before planning or building, or searching guide topics.\n" +
    "Don't use when: finding callable tools to execute actions (use search_tools instead) or inspecting live published HTML/DOM (use fetch_published_page or site_collect_page_evidence instead).\n" +
    "Arguments: operation — required 'overview', 'search', or 'explain'; topic — required for 'explain' (one lowercase topic id matching ^[a-z][a-z0-9-]{0,63}$ from overview; call once per topic) or 'search' (1–200 chars; 'query' is accepted as an alias), and must be omitted for 'overview'.\n" +
    "Returns: Permission-filtered capability cards, live facts, workflows, and tool/doc pointers for overview/explain, or matching topic cards for search.\n" +
    "Side effects: None; read-only inspection of guide topics and live facts. Never modifies site state or builds content.\n" +
    "Fails when: throws ToolInputError if caller lacks admin.assistant.use, extra keys are supplied, operation is invalid, topic is passed to overview, search text is blank/over 200 chars, explain topic id is malformed or not visible to the caller, both query and topic are passed, or a multi-item topic array is passed.\n" +
    'Keywords: site guide, how site works, capability overview. Example requests: "Explain how publishing works on this site"; "Give me an overview of what features are set up here".',
  sideEffects: "none" as const, authorization: { permission: "admin.assistant.use" }, inputSchema: SITE_GUIDE_SCHEMA,
  inputExample: { operation: "overview" },
}] });
export const siteGuideDerivedRisk: DerivedRiskByToolId = new Map([["site_guide", "none"]]);

/** Validate tool modes, preserving the generic service's hidden-topic error contract. */
export function readSiteGuideInput({ input }: { input: unknown }, _options: Record<string, never> = {}): { operation: "overview"; topic?: never } | { operation: "search" | "explain"; topic: string } {
  const record = requireInputRecord({ input });
  if (Object.keys(record).some(key => key !== "operation" && key !== "topic")) throw new ToolInputError({ message: "site_guide accepts only operation and topic." });
  if (record.operation !== "overview" && record.operation !== "explain" && record.operation !== "search") throw new ToolInputError({ message: "site_guide: operation must be overview, explain or search." });
  if (record.operation === "overview") {
    assertOverviewInput({ topic: record.topic });
    return { operation: "overview" };
  }
  if (record.operation === "search") {
    return { operation: "search", topic: readSearchTopic({ topic: record.topic }) };
  }
  if (typeof record.topic !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(record.topic)) throw new ToolInputError({ message: "site_guide: explain requires a topic id from overview." });
  return { operation: "explain", topic: record.topic };
}

/** Overview has no selector; fail before guide construction. O(1), no effects. */
function assertOverviewInput({ topic }: { topic: unknown }, _options = {}) {
  if (topic !== undefined) throw new ToolInputError({ message: "site_guide: topic is only accepted with operation explain or search." });
}

/** Bound search text independently of explain's topic-id contract. No effects; O(q) trim. */
function readSearchTopic({ topic }: { topic: unknown }, _options = {}): string {
  if (typeof topic !== "string" || !topic.trim() || topic.length > 200) throw new ToolInputError({ message: "site_guide: search requires topic (or query) with 1..200 characters." });
  return topic.trim();
}

/** Compatibility for the installed Jini version until declared schema aliases are published.
 * Read aliases from the schema so there is only one declaration; newer Jini consumes it first.
 * @complexity O(k) input copying; no I/O. Conflicting spellings are refused before authorization.
 */
function normalizeGuideInput({ input }: { input: Readonly<Record<string, unknown>> }, _options = {}) {
  const alias = SITE_GUIDE_SCHEMA.properties.topic.aliases.find(key => Object.hasOwn(input, key));
  if (alias && Object.hasOwn(input, "topic")) throw new ToolInputError({ message: `Conflicting inputs '${alias}' and 'topic'. Send only 'topic'.` });
  const { [alias ?? "topic"]: topic, ...rest } = input;
  const notes = alias ? [`${alias}→topic`] : [];
  const normalized = topic === undefined ? rest : { ...rest, topic };
  if (!Array.isArray(topic)) return { input: normalized, notes };
  if (topic.length !== 1 || typeof topic[0] !== "string") {
    throw new ToolInputError({ message: 'site_guide accepts one topic per call. To explain several, send a separate site_guide({"operation":"explain","topic":"<topic id>"}) call for each topic; use operation "overview" to list topic ids.' });
  }
  return { input: { ...normalized, topic: topic[0] }, notes: [...notes, "topic: one-item string array→string"] };
}

/** Search only the permission-filtered overview; hidden topics and their facts are never read.
 * @complexity O(t*q) for bounded overview text t and at most 200 query characters q; no extra I/O.
 */
export async function searchGuide({ guide, caller, topic }: { guide: Pick<ReturnType<typeof createTovuSiteGuide>, "run">; caller: { principalId: string }; topic: string }, _options = {}) {
  const result = await guide.run({ caller, operation: "overview" }) as { topics: Array<{ id: string; title: string; summary: string }> };
  const words = topic.toLowerCase().split(/\s+/u);
  const topics = result.topics.filter(card => {
    const text = `${card.id} ${card.title} ${card.summary}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  return { ...result, operation: "search", topics };
}

/** Compose a read-class tool over the host guide; caller identity comes only from execution ctx.
 * @returns One risk-cross-checked registration; direct approval and no mutation access.
 * @complexity O(1) registration. The guide owns permission filtering and fresh reads.
 * @example buildSiteGuideRegistrations({ deps }, { engine });
 */
export function buildSiteGuideRegistrations({ deps }: { deps: TovuSiteGuideDeps }, options: { engine?: SiteGuideEngine } = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "site-guide", catalogModule: "server/runtime/composition/site-guide-tools.ts", catalog, derivedRisk: siteGuideDerivedRisk,
    metadata: toolMetadata,
    inputNormalizers: { site_guide: normalizeGuideInput },
    handlers: { site_guide: async ctx => {
      const parsed = readSiteGuideInput({ input: ctx.input });
      // Same assistant-use floor as the discovery catalog, followed by per-topic domain gates.
      const decision = await deps.authorize({ principalId: ctx.principal.id, workspaceId: deps.workspaceId, permission: "admin.assistant.use" });
      if (!decision.allowed) throw new ToolInputError({ message: "site_guide: this caller may not use the admin assistant." });
      try {
        const guide = createTovuSiteGuide({ deps }, options);
        const caller = { principalId: ctx.principal.id };
        if (parsed.operation === "search") {
          return await searchGuide({ guide, caller, topic: parsed.topic });
        }
        return await guide.run({ caller, operation: parsed.operation, topic: parsed.topic });
      } catch (error) {
        if (error instanceof Error && error.name === "SiteGuideInputError") throw new ToolInputError({ message: error.message });
        throw error;
      }
    } },
  }).map(registration => ({ ...registration, invocationSchema: SITE_GUIDE_INVOCATION_SCHEMA }));
}

/** Shared by every admin CLI vendor and BYOK through the existing first-party manifest. */
export function contributeSiteGuideTools(_input: Record<string, never>, options: { engine?: SiteGuideEngine } = {}): ToolContributor<TovuSiteGuideDeps, unknown> {
  return { domain: "site-guide", risk: siteGuideDerivedRisk, build: deps => buildSiteGuideRegistrations({ deps }, options) };
}
