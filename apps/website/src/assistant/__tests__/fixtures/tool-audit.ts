/** Focused audit tests bind the daemon owner with deterministic clocks/ids where supplied. */
import { randomUUID } from "node:crypto";
import type { ToolExecutor } from "@jini-ai/daemon";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { withToolAttemptAudit as withDaemonAttemptAudit } from "@jini-ai/daemon/tool-audit";
import { readToolErrorId } from "@jini-ai/daemon/tool-recovery";
import type { AppendToolCatalogAttemptOptions } from "../../tool-audit-preset.js";
interface ToolAttemptAuditOptions extends AppendToolCatalogAttemptOptions { workspaceId: string }
function auditPorts(required: { sink: ToolAttemptAuditSink }, options: AppendToolCatalogAttemptOptions) {
  return { ...required, now: options.now ?? (() => new Date().toISOString()), newAttemptId: options.newAttemptId ?? randomUUID };
}
function auditOptions(options: AppendToolCatalogAttemptOptions) {
  return { onSinkError: options.onSinkError ?? (() => console.error("[tool-audit] sink threw; execution is unaffected")) };
}
export function withToolAttemptAudit(required: { inner: ToolExecutor; sink: ToolAttemptAuditSink }, options: ToolAttemptAuditOptions): ToolExecutor {
  return withDaemonAttemptAudit({ ...required, ...auditPorts(required, options), workspaceId: options.workspaceId, readErrorId: readToolErrorId }, auditOptions(options));
}
