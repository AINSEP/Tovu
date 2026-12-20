import { createHash } from "node:crypto";
import type { ToolDescriptor } from "@jini-ai/core";

export const SITE_TOOL_CATALOG_PAGING_HEADER = "x-tovu-catalog-pages";
export const SITE_TOOL_CATALOG_PAGE_BYTES = 4 * 1024 * 1024;
export const SITE_TOOL_CATALOG_MAX_PAGES = 16;

/** Encode one page and fingerprint the ordered descriptors so subsequent requests can detect a changed catalog. */
export function encodeSiteToolCatalogPage({ tools, offset }: {
  tools: readonly ToolDescriptor[]; offset: number;
}, _optional = {}) {
  const hash = createHash("sha256");
  const page: string[] = [];
  // Leave room for the fingerprint, cursor and envelope.
  let remaining = SITE_TOOL_CATALOG_PAGE_BYTES - 256;
  for (const [index, tool] of tools.entries()) {
    const encoded = JSON.stringify(tool);
    hash.update(encoded).update("\n");
    if (index !== offset + page.length) continue;
    const bytes = Buffer.byteLength(encoded) + 1;
    if (bytes > remaining) continue;
    page.push(encoded);
    remaining -= bytes;
  }
  if (offset < tools.length && page.length === 0) return undefined;
  const snapshot = hash.digest("hex");
  const end = offset + page.length;
  const nextOffset = end < tools.length ? end : null;
  return { snapshot, body: `{"tools":[${page.join(",")}],"page":${JSON.stringify({ snapshot, nextOffset })}}` };
}
