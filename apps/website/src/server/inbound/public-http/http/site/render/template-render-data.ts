import { formatMoney } from "@jini-ai/commerce/money";
import { buildTemplateRenderData as buildTemplateRenderDataWithPorts } from "@jini-ai/cms/public-http/http/site/render/template-render-data";
import type { SiteRenderContext } from "@jini-ai/cms/public-http/http/site/render-context";
import { renderPostBody } from "./post-body.js";

/** Structured-cloneable data supplied to both template workers. */
export interface SandboxRenderInput {
  source: string;
  ctx: SiteRenderContext;
}

/** Both theme workers accept the same envelope and report errors for their own engine. */
export function readSandboxRenderInput({ workerData }: { workerData: unknown }, _optional = {}): SandboxRenderInput | undefined {
  if (
    typeof workerData === "object" && workerData !== null &&
    typeof (workerData as { source?: unknown }).source === "string" &&
    typeof (workerData as { ctx?: unknown }).ctx === "object"
  ) return workerData as SandboxRenderInput;
  return undefined;
}

/** Host binding of the shared template-data builder: one body renderer and the catalog's money
 *  formatter. Shared by BOTH engine workers (`liquid-worker.ts`, `handlebars-worker.ts`) so the data
 *  contract a theme author writes against is the same in Liquid and Handlebars. */
export function buildTemplateRenderData(ctx: SiteRenderContext): Record<string, unknown> {
  return buildTemplateRenderDataWithPorts({ ctx, renderPostBody, formatMoney });
}
