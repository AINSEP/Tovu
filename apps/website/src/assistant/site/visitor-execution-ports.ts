import type { SiteAssistantPublicError } from "./public-errors.js";
import type { FrontendSessionOwner } from '@jini-ai/core/contracts/site/daemon';
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import type { VisitorToolPolicy } from "@jini-ai/core/contracts/site/site-assistant-visitor-tools-management";
import type { VisitorToolBudgets } from "./visitor-tool-budgets.js";
import type { VisitorConfirmations } from "./visitor-confirmations.js";
import type { ToolConfirmationDirective } from "@jini-ai/core/contracts/site/client-directives";


export interface VisitorExecutionPorts {
  readonly owner?: FrontendSessionOwner;
  readonly publicationRevision?: string;
  readonly requiresConfirmation?: (required: { toolId: string; input: unknown }) => boolean;
  readonly initialPolicy: VisitorToolPolicy | null;
  /** Re-read at each invocation, including Off changes during a running model turn. */
  readonly readPolicy: () => Promise<VisitorToolPolicy | null>;
  /** Value-row revision from the settings owner; required to execute Ask, optional for legacy Auto. */
  readonly readSnapshot?: () => Promise<{ policy: VisitorToolPolicy | null; revision: string }>;
  readonly confirmation?: VisitorConfirmations & { readonly emit: (directive: ToolConfirmationDirective) => void };
  readonly budgets: VisitorToolBudgets;
  readonly ip: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly clock: { nowMs(): number; nowIso(): string };
  readonly ids: { newId(): string };
  readonly sink: ToolAttemptAuditSink;
  readonly recordExecutionFailure?: (required: { error: unknown; executionId: string }) => SiteAssistantPublicError;
  readonly reportError: (required: { error: unknown }, optional?: Record<string, never>) => void;
  readonly signal?: AbortSignal;
}
