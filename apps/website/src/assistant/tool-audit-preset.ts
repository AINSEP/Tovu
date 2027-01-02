/** Host IDs/clocks and unscoped catalog attribution; the audit lifecycle is Jini-owned. */
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { randomUUID } from "node:crypto";
import type { ToolCatalogQuery } from "@jini-ai/daemon/http";
import { withToolCatalogAudit as withDaemonCatalogAudit,
  appendToolCatalogAttempt as appendDaemonCatalogAttempt } from "@jini-ai/daemon/tool-audit";
import type { ToolCatalogAuditIdentity, ToolCatalogAttemptEvent } from "@jini-ai/daemon/tool-audit";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";
export { searchToolsAuditDetail, describeToolAuditDetail } from "@jini-ai/daemon/tool-audit";
export type { ToolCatalogAuditIdentity, ToolCatalogAttemptEvent } from "@jini-ai/daemon/tool-audit";
export const SEARCH_TOOLS_TOOL_ID = "search_tools";
export const DESCRIBE_TOOL_TOOL_ID = "describe_tool";
export interface AppendToolCatalogAttemptOptions {
  now?: () => string; newAttemptId?: () => string; onSinkError?: (error: unknown) => void;
}
function auditPorts(required: { sink: ToolAttemptAuditSink }, options: AppendToolCatalogAttemptOptions) {
  return { ...required, now: options.now ?? (() => new Date().toISOString()), newAttemptId: options.newAttemptId ?? randomUUID };
}
/** Report both synchronous and rejected audit writes without exposing credentials. */
export function logToolAuditFailure(error: unknown): void {
  console.error("[tool-audit] sink threw; execution is unaffected", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
}
function auditOptions(options: AppendToolCatalogAttemptOptions) {
  return { onSinkError: options.onSinkError ?? logToolAuditFailure };
}
export function appendToolCatalogAttempt(required: { sink: ToolAttemptAuditSink; event: ToolCatalogAttemptEvent }, options: AppendToolCatalogAttemptOptions = {}): void {
  appendDaemonCatalogAttempt({ ...required, ...auditPorts(required, options) }, auditOptions(options));
}
// Local CLI catalog routes carry no per-request identity; never pretend these are real run/user IDs.
export function withToolCatalogAudit(required: { catalog: ToolCatalogQuery; sink: ToolAttemptAuditSink; identity: ToolCatalogAuditIdentity }, options: AppendToolCatalogAttemptOptions = {}): ToolCatalogQuery {
  return withDaemonCatalogAudit({ ...required, ...auditPorts(required, options), searchToolId: SEARCH_TOOLS_TOOL_ID, describeToolId: DESCRIBE_TOOL_TOOL_ID }, auditOptions(options));
}
