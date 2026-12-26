import { ToolInputError, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import type { SurfaceDetail } from "@jini-ai/core/contracts/cards";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { requireHumanConfirm } from "./human-confirm.js";

const EXAMPLE_ORIGIN = "https://site.invalid/";

type MarkupResource = { code: string; sources: readonly string[] };

/** Use literal source spans for review. Parsing identifies active elements without executing them. */
export function markupResources({ html }: { html: string }, _optional = {}): MarkupResource[] {
  if (!/<(?:script|iframe)\b/i.test(html)) return [];
  const pending = parseFragment(html, { sourceCodeLocationInfo: true, scriptingEnabled: true }).childNodes.reverse();
  const elements: DefaultTreeAdapterTypes.Element[] = [];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || !("tagName" in node)) continue;
    elements.push(node);
    for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push(node.childNodes[index]!);
  }
  const base = elements.find(node => node.tagName === "base" && node.attrs.some(attr => attr.name === "href"));
  const baseHref = base?.attrs.find(attr => attr.name === "href")?.value;
  return elements.flatMap(node => resourceAt({ node, html, baseHref }));
}

function resourceAt(
  { node, html, baseHref }: { node: DefaultTreeAdapterTypes.Element; html: string; baseHref?: string },
  _optional = {},
): MarkupResource[] {
  if (node.tagName !== "script" && node.tagName !== "iframe") return [];
  const span = node.sourceCodeLocation;
  if (!span) return [];
  const sources = node.attrs.filter(attr => attr.name === "src" || attr.name === "href")
    .flatMap(attr => listedSources({ value: attr.value, baseHref }));
  const embedded = node.attrs.find(attr => attr.name === "srcdoc");
  if (embedded) sources.push(...markupResources({ html: embedded.value }).flatMap(resource => resource.sources));
  return [{ code: html.slice(span.startOffset, span.endOffset), sources: [...new Set(sources)] }];
}

function listedSources({ value, baseHref }: { value: string; baseHref?: string }, _optional = {}): string[] {
  if (!baseHref) return [value];
  const base = URL.parse(baseHref, EXAMPLE_ORIGIN);
  const resolved = base && URL.parse(value, base.href);
  return resolved && resolved.origin !== EXAMPLE_ORIGIN.slice(0, -1)
    ? [value, baseHref, resolved.href]
    : [value, baseHref];
}

/** Compare occurrences, so adding a second copy also requires its own review. */
export function addedMarkupResources({ before, after }: { before: string; after: string }, _optional = {}): MarkupResource[] {
  const counts = new Map<string, number>();
  for (const resource of markupResources({ html: before })) {
    const key = JSON.stringify(resource);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return markupResources({ html: after }).filter(resource => {
    const key = JSON.stringify(resource);
    const count = counts.get(key) ?? 0;
    if (count === 0) return true;
    counts.set(key, count - 1);
    return false;
  });
}

/** The interactive exchange accepts a single human answer. Scheduled consent cannot cover code. */
export async function requireMarkupApproval(
  { ctx, surfaces, toolId, target, resources }: {
    ctx: ToolExecutionContext; surfaces?: HumanConfirmSurfaceDeps; toolId: string;
    target: string; resources: readonly MarkupResource[];
  },
  options: ToolExecutionOptions = {},
): Promise<void> {
  if (resources.length === 0) return;
  if (ctx.run.scheduled || !surfaces || !options.emitSurface) {
    throw new ToolInputError({ message: "Script and iframe changes require approval in an interactive chat. Nothing was written." });
  }
  const approver = { toolId, principalId: ctx.principal.id };
  await surfaces.assertAccessApprover?.(approver);
  const result = await requireHumanConfirm({ ctx, surfaces, spec: {
    toolId,
    errorCode: "MARKUP_REVIEW",
    title: "Save these script or iframe changes?",
    description: "Review the exact markup and source values before saving.",
    details: [
      { label: "Target", value: target },
      ...markupReviewDetails({ resources }),
    ],
    confirmLabel: "Approve and save",
  } }, options);
  if (!result.confirmed) throw new ToolInputError({ message: "The script or iframe changes were not approved. Nothing was written." });
  await surfaces.assertAccessApprover?.(approver);
  ctx.signal.throwIfAborted();
}

/** Let an operation that already has a card disclose the same exact markup and sources. */
export function markupReviewDetails(
  { resources }: { resources: readonly MarkupResource[] },
  _optional = {},
): SurfaceDetail[] {
  return resources.flatMap(resource => [
    { label: "Code", value: resource.code, format: "code" as const },
    ...resource.sources.map(value => ({ label: "Source", value, format: "code" as const })),
  ]);
}
