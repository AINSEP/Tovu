import { McpUiHost } from "@jini-ai/ui/mcp-ui";
import { ChartDrawReportContext } from "@jini-ai/ui/charts/react";
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from "@jini-ai/ui/interactive-ui";
import { buildA2uiCatalogFromRegistry } from "@jini-ai/ui/a2ui";
import { getAgentModelContext } from "@jini-ai/agentic/dom";
import type { ChatSurfaces } from "@jini-ai/chat/react";

/** Imported images already have a site media URL; use that route's existing access and serving policy. */
function allowSiteMediaImage({ url }: { url: string }, _optional = {}): boolean {
  const base = globalThis.document.baseURI;
  if (!URL.canParse(url, base)) return false;
  const image = new URL(url, base);
  return image.origin === globalThis.location.origin && image.pathname.startsWith("/m/");
}

/** Tovu picks the iframe host, component registry and WebMCP probe; chat only states the port. */
export const chatSurfaces = {
  mcpUi: { Host: McpUiHost },
  // Without the report provider the assistant is never told whether a chart it sent was drawn.
  interactiveUi: { defaultRegistry: DEFAULT_INTERACTIVE_UI_REGISTRY, DrawReportProvider: ChartDrawReportContext.Provider },
  a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry, allowImageUrl: allowSiteMediaImage },
  page: { getModelContext: getAgentModelContext },
} satisfies ChatSurfaces;
