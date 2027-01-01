import { META_TOOLS } from "@jini-ai/mcp";
import { resolveDelegatedInput } from "@jini-ai/daemon/byok-meta-tool-result";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { describeToolAuditDetail, searchToolsAuditDetail } from "./tool-audit-preset.js";

export function isDelegatedGateway(name: string): boolean {
  return name === META_TOOLS.execute || name === META_TOOLS.executeReadonly;
}

export function catalogAuditDetail({ name, input, text, ok }: { name: string; input: unknown; text?: string; ok: boolean }) {
  const candidate = { value: input };
  if (!isNonArrayRecord(candidate)) return undefined;
  const params = candidate.value;
  if (name === META_TOOLS.describe && "id" in params && typeof params.id === "string") {
    const { id } = params;
    return describeToolAuditDetail({ id, entry: ok ? { id } : null }, {});
  }
  if (name !== META_TOOLS.search || !("query" in params) || typeof params.query !== "string") return undefined;
  return searchToolsAuditDetail({
    query: params.query,
    limit: searchLimit({ input: params }),
    hits: ok ? readSearchAuditHits({ text }) : [],
  }, {});
}

function searchLimit({ input }: { input: object }): number {
  return "limit" in input && typeof input.limit === "number" ? input.limit : 10;
}

function readSearchAuditHits({ text }: { text?: string }): { id: string }[] {
  if (!text) return [];
  try {
    const hits: unknown = JSON.parse(text);
    if (!Array.isArray(hits)) return [];
    return hits.flatMap((hit: unknown) => {
      const row = { value: hit };
      return isNonArrayRecord(row) && typeof row.value.id === "string" ? [{ id: row.value.id }] : [];
    });
  } catch {
    return [];
  }
}

export function normalizeProviderCall({ name, input }: { name: string; input: unknown }) {
  const args = { value: input };
  if (!isDelegatedGateway(name) || !isNonArrayRecord(args)) return { ok: true as const, call: { name, input } };
  // Older providers sometimes encode the nested input as text. Jini still validates the envelope and command.
  // This normalization moves into Jini 0.7.12, then this helper is deleted.
  const normalized = resolveDelegatedInput({ raw: args.value.input });
  if (!normalized.ok) return normalized;
  const envelope = { ...args.value };
  if (typeof envelope.toolId === "string") envelope.toolId = envelope.toolId.trim();
  envelope.input = normalized.input ?? {};
  return { ok: true as const, call: { name, input: envelope } };
}
