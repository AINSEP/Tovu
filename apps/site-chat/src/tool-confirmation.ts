import type { ToolConfirmationDirective } from "@jini-ai/core/contracts/site/client-directives";

// Visitor confirmation is a live transport directive, never a transcript/history event.

/** How long a live card can be answered. The server holds the call this long and no longer, so the
 *  card and the parked turn end together. */
export const VISITOR_APPROVAL_WAIT_MS = 60_000;

/** Keep field bounds explicit without folding four decisions into the directive parser. */
function boundedText({ value, max }: { value: unknown; max: number }, _options = {}): boolean {
  return typeof value === 'string' && value.length <= max;
}

/** Narrow only the server directive channel. Model text and tool output never call this parser. */
export function parseToolConfirmation({ value }: { value: unknown }, _options = {}): ToolConfirmationDirective | null {
  if (!value || typeof value !== 'object') return null;
  const directive = value as Record<string, unknown>;
  if (directive.kind !== 'tool_confirmation') return null;
  if (typeof directive.challengeId !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(directive.challengeId)) return null;
  if (!boundedText({ value: directive.title, max: 200 })) return null;
  if (!boundedText({ value: directive.summary, max: 240 })) return null;
  return directive as unknown as ToolConfirmationDirective;
}

/** The live card's answer port: the host injects its transport's approval answer. */
export type AnswerToolConfirmation = (required: { challengeId: string; allow: boolean }, optional?: Record<string, never>) => Promise<boolean>;
