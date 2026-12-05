/** Project the desktop wire events identically for the renderer and detached session capture. */
import type { RunAgentPayload } from "@jini-ai/protocol";
import { parseUsageEvent } from "@jini-ai/chat/core/run-events";
import type { AgentEvent, ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";
import type { RunHandlers } from "@jini-ai/chat/core";

type Pad = Record<string, never>;
type ProjectionPorts = {
  isDesktopTool(required: { agentToolName: string }, optional?: Pad): boolean;
  onToolInputDelta?: RunHandlers["onToolInputDelta"];
};
interface ProjectionState extends ProjectionPorts {
  /**
   * Tool-use ids already rendered.
   *
   * `@jini-ai/protocol` states outright that run-event delivery is at-least-once and that the
   * client reducer deduplicates, so this is the reducer holding up its end — and it is not
   * theoretical: `@jini-ai/agent-runtime`'s Claude stream parser emits each `tool_use` twice
   * (once from the streaming `content_block_stop`, once again from the `assistant` wrapper, whose
   * `streamedToolUseIds` guard misses when the wrapper itself arrives twice). Verified live against
   * Claude Code 2.1.221: two distinct log cursors, identical `toolu_…` id.
   */
  readonly renderedToolUseIds: Set<string>;
  /** Agent-reported tool-use ids whose `tool_result` must be dropped too — see `translateAgentPayload`. */
  readonly mirroredToolUseIds: Set<string>;
}

function isMediaBlock(value: unknown): value is ToolResultMediaBlock {
  if (typeof value !== 'object' || value === null) return false;
  const block = value as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown };
  if (block.type === 'text') return typeof block.text === 'string';
  return block.type === 'image' && typeof block.mimeType === 'string' && typeof block.data === 'string';
}

function mediaBlocks({ media }: { media: unknown }, _options: Record<string, never> = {}): readonly ToolResultMediaBlock[] {
  return Array.isArray(media) ? media.filter(isMediaBlock) : [];
}

function translateStatus({ payload }: { payload: Extract<RunAgentPayload, { type: 'status' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'status', label: payload.label, ...(payload.detail === undefined ? {} : { detail: payload.detail }) };
}

function translateTextDelta({ payload }: { payload: Extract<RunAgentPayload, { type: 'text_delta' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'text', text: payload.delta };
}

function translateThinkingDelta({ payload }: { payload: Extract<RunAgentPayload, { type: 'thinking_delta' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'thinking', text: payload.delta };
}

/**
 * A `desktop.*` call reaches the transcript TWICE by design: once as the agent's own view of the
 * MCP call it made, and once as the `DelegatedToolBridge`'s canonical record of executing it. The
 * bridge's is the one that matters — it is the pair the deny-by-default gate actually produced,
 * and it carries the real verb name rather than the client's MCP alias — so the agent's mirror is
 * dropped here, along with the `tool_result` that will follow it.
 */
function translateToolUse(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_use' }>; record: ProjectionState }, _options: Record<string, never> = {},
): AgentEvent | null {
  if (record.isDesktopTool({ agentToolName: payload.name })) {
    record.mirroredToolUseIds.add(payload.id);
    return null;
  }
  if (record.renderedToolUseIds.has(payload.id)) return null;
  record.renderedToolUseIds.add(payload.id);
  return { kind: 'tool_use', id: payload.id, name: payload.name, input: payload.input };
}

/** An ephemeral live preview the port routes through its own handler rather than the persisted event list. */
function translateToolInputDelta(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_input_delta' }>; record: ProjectionState }, _options: Record<string, never> = {},
): AgentEvent | null {
  record.onToolInputDelta?.(payload.id, payload.name, payload.delta);
  return null;
}

function translateToolResult(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_result' }>; record: ProjectionState }, _options: Record<string, never> = {},
): AgentEvent | null {
  if (record.mirroredToolUseIds.has(payload.toolUseId)) return null;
  const blocks = mediaBlocks({ media: payload.media });
  return {
    kind: 'tool_result',
    toolUseId: payload.toolUseId,
    content: payload.content,
    isError: payload.isError === true,
    // `media` is `unknown` on the wire by design (`@jini-ai/protocol` sits below every feature
    // package). `@jini-ai/chat` ports the same block vocabulary, so this narrows rather than
    // reinterprets — and drops anything that is not a recognised block instead of trusting it.
    ...(blocks.length === 0 ? {} : { media: blocks }),
  };
}

// Share the usage owner with web chat, including cumulative/session cost guards.
function translateUsage({ payload }: { payload: Extract<RunAgentPayload, { type: 'usage' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return parseUsageEvent({ payload: { ...payload } });
}

function translateRaw({ payload }: { payload: Extract<RunAgentPayload, { type: 'raw' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'raw', line: payload.line };
}

type PayloadTranslator = (input: { payload: RunAgentPayload; record: ProjectionState }) => AgentEvent | null;

/**
 * One entry per named wire variant, keyed by `payload.type`. Anything not listed here — `stage_*`,
 * `surface_*`, `a2ui`, `mcp-ui`, and any future addition — falls through `translateAgentPayload`'s
 * `ext` escape hatch below rather than needing its own entry, so this table only grows when a
 * variant needs REAL handling, not for every wire addition.
 */
const payloadTranslators: Record<string, PayloadTranslator> = {
  status: translateStatus as PayloadTranslator,
  text_delta: translateTextDelta as PayloadTranslator,
  thinking_delta: translateThinkingDelta as PayloadTranslator,
  thinking_start: () => null, // The bracket carries no content of its own.
  tool_use: translateToolUse as PayloadTranslator,
  tool_input_delta: translateToolInputDelta as PayloadTranslator,
  tool_result: translateToolResult as PayloadTranslator,
  usage: translateUsage as PayloadTranslator,
  raw: translateRaw as PayloadTranslator,
};

/**
 * Reduces one `agent` wire payload to the renderable event, or to a `onToolInputDelta` side effect.
 * Returning `null` means "nothing to render". Dispatch is a lookup against `payloadTranslators`
 * rather than a switch over ten variants — each variant's own logic lives in its own named
 * `translate*` function above, independently readable and independently low-complexity.
 */
function translateAgentPayload({ payload, record }: { payload: RunAgentPayload; record: ProjectionState }, _options: Record<string, never> = {}): AgentEvent | null {
  const translator = payloadTranslators[payload.type];
  if (translator === undefined) {
    // Every remaining variant is host-specific scaffolding no producer in this app emits. Carried
    // through the `ext` escape hatch rather than dropped, so a future producer shows up in the
    // transcript instead of vanishing.
    return { kind: 'ext', name: payload.type, data: payload };
  }
  return translator({ payload, record });
}

export function createWorkspaceAgentProjection(
  ports: ProjectionPorts,
  _optional: Pad = {},
): { agentEvent(required: { payload: RunAgentPayload }, optional?: Pad): AgentEvent | null } {
  const record: ProjectionState = { ...ports, renderedToolUseIds: new Set(), mirroredToolUseIds: new Set() };
  return { agentEvent: ({ payload }, _optional = {}) => translateAgentPayload({ payload, record }) };
}
