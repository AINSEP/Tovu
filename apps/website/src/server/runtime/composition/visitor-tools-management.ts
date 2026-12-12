import { VISITOR_PAGE_CAPABILITIES } from '#src/assistant/site/visitor-page-tools';
/** Compose the CMS visitor policy over settings; no admin tool catalog, plugin loader or credentials. */
import { SITE_ASSISTANT_TOOL_SCHEMAS } from "#src/assistant/site/tools";
import { VISITOR_TOOL_PRESENTATION } from "#src/assistant/site/visitor-tool-presentation";
import { createVisitorToolsManagement, type VisitorToolsServiceDeps } from "@jini-ai/cms/settings/site/visitor-tools-service";
import { VISITOR_TOOLS_HOST, SETTINGS_WRITE_POLICIES } from "#src/features/settings/settings-write-policies";
import type { VisitorToolDescriptor } from "@jini-ai/core/contracts/site/site-assistant-visitor-tools-management";

/** Seven reviewed page tools, three CMS reads and site_guide. Later visitor-source declarations extend listCatalog,
 * never by enumerating the admin registry. Page actions affect only the visitor's current page.
 * @complexity O(1), eleven fixed entries. @example builtinVisitorToolsCatalog({});
 */
export function builtinVisitorToolsCatalog(_required: Record<string, never>, _options = {}): readonly VisitorToolDescriptor[] {
  return [...VISITOR_PAGE_CAPABILITIES.map(capability => ({ id: capability.id, description: capability.description, ...VISITOR_TOOL_PRESENTATION[capability.id as keyof typeof VISITOR_TOOL_PRESENTATION] })), ...SITE_ASSISTANT_TOOL_SCHEMAS.map(schema => ({ id: schema.name, description: schema.description, ...VISITOR_TOOL_PRESENTATION[schema.name] })),
    { id: "site_guide", description: "Read-only guide to the site's public visitor capabilities.", ...VISITOR_TOOL_PRESENTATION.site_guide }]
    .map<VisitorToolDescriptor>(tool => ({ ...tool, title: tool.id.replaceAll("_", " "), source: "builtin", sourceRevision: "builtin-v2-page", effect: visitorToolEffect({ toolId: tool.id }), availability: { available: true } }));
}

/** Shared composition for memory and durable roots; future plugin/T4 sources use the service catalog port.
 * @complexity O(1). @example composeVisitorToolsManagement({workspaceId, settings, ready});
 */
export function composeVisitorToolsManagement(required: Omit<VisitorToolsServiceDeps, "listCatalog" | "visitorTools" | "writePolicies">, _options = {}) {
  return createVisitorToolsManagement({ deps: { ...required, visitorTools: VISITOR_TOOLS_HOST, writePolicies: SETTINGS_WRITE_POLICIES, listCatalog: async () => builtinVisitorToolsCatalog({}) } });
}

function visitorToolEffect({ toolId }: { toolId: string }): 'read' | 'write' {
  return VISITOR_PAGE_CAPABILITIES.find(capability => capability.id === toolId)?.risk === 'write' ? 'write' : 'read';
}
