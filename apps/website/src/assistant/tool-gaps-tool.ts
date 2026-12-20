import { buildDomainRegistrations, indexCatalogById, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolRegistration } from '@jini-ai/core';
import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import type { ToolGapsToolDeps } from '@jini-ai/core/contracts/site/assistant-host-ports';

export const toolGapsDerivedRisk: DerivedRiskByToolId = new Map([['tool_gaps_list', 'none']]);

/** The owner-only audit tool's catalog, shared by registration and contract checks. */
export const toolGapsAgentToolCatalog: AgentToolDefinition[] = [{ name: 'tool_gaps_list', sideEffects: 'none',
    description:
      'List recent assistant tool-gap and native CLI fallback audit entries for the installation owner.\n' +
      'Use when: the site owner wants to review when an agent fell back to Bash, direct file edits, or other native CLI tools instead of a site tool.\n' +
      "Don't use when: you want general server logs (use system_server_logs_read instead) or past chat messages (use assistant_history_list instead).\n" +
      'Arguments: Takes no arguments; pass an empty object {}.\n' +
      'Returns: { entries } where each entry records the timestamp, site, chat id, provider, tool, redacted command/path summary, event type (tool_gap or native_tool_used), and any model tool-gap note.\n' +
      'Side effects: None; read-only audit lookup. Never executes commands or returns raw CLI inputs or outputs.\n' +
      'Fails when: authorization denies non-owner principals, throws ToolInputError if the caller is not the installation owner, or throws ToolInputError if tool gap audit storage is unavailable.\n' +
      'Keywords: tool gaps, cli fallbacks, missing tools. Example requests: "Show me where the assistant had to fall back to shell commands"; "List recent missing tool gaps on my site".',
    authorization: { permission: 'system.read' },
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
}];

/** Owner-only read of native fallback audit metadata, using the same reader as Observability.
 * O(n) in the bounded audit read. Never executes a command or returns raw CLI inputs/outputs. */
export function buildToolGapsRegistrations(required: ToolGapsToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata, domain: 'tool-gaps',
    catalogModule: 'assistant/tool-gaps-tool.ts', catalog: indexCatalogById({ catalog: toolGapsAgentToolCatalog }),
    derivedRisk: toolGapsDerivedRisk, handlers: {
    tool_gaps_list: async ({ principal }) => {
      if (principal.id !== await required.ownerPrincipalId) throw new ToolInputError({ message: 'Only the owner can read tool gaps.' });
      if (!required.toolGaps) throw new ToolInputError({ message: 'Tool gap audit storage is unavailable.' });
      return { entries: await required.toolGaps.list({ workspaceId: required.workspaceId, principalId: principal.id }, {}) };
    },
  } }).map(registration => ({ ...registration,
    policy: { authorize: async ({ principal }) => principal.id === await required.ownerPrincipalId ? 'allow' : 'deny' },
  }));
}
