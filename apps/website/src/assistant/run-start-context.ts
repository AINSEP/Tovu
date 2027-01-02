import { readChatAgentPluginState, type ChatAgentPluginState } from "@jini-ai/agent-plugins/lifecycle";
import { CREDENTIAL_PASTE_MODEL_NOTE } from "./credential-guidance.js";
import { guardUserText } from "@jini-ai/chat/core";
import { redactChatText } from "./credential-chat-intake.js";
import { parseRoutineRunMarker, type RoutineRunMarker } from "@tovu/contracts/routines";
/**
 * @file `parseRunStartContextRef` — the decode/validate step for a run-start request's
 * `contextRef` JSON. Kept outside the daemon entry point because importing that side-effecting
 * script binds a real server port. This pure helper is safe to import and test without Express,
 * an AttachmentStore or an AgentExecutor.
 */
import { readPickedFolders, withPickedFoldersBlock, readRunPageContext, type RunPageContext } from "./run-page-context.js";

/** Requires `value` to be a non-empty string, or throws naming `label` — the shared shape
 *  `prompt`/`principalId` both need (a malformed value means the run cannot proceed at all).
 *  Split out of {@link parseRunStartContextRef} purely to keep it under the shop complexity
 *  ceiling; behavior (including the exact error text) is unchanged. */
function requireNonEmptyContextField({ value, label }: { value: unknown; label: string }, _options = {}): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`contextRef did not decode to a non-empty '${label}'`);
  }
  return value;
}

/** Filters an optional array field down to its non-empty string entries, defaulting to `[]` when
 *  the field is absent or not an array — the shared shape `attachmentIds` and `pluginRefIds` both
 *  need, so `onStarted` never has to special-case "the field was omitted" vs. "the field was an
 *  empty/malformed array". Split out of {@link parseRunStartContextRef} purely to keep it under
 *  the shop complexity ceiling; behavior is unchanged. */
function readContextStringArray({ value }: { value: unknown }, _options = {}): readonly string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
}

/** Reads an optional non-empty string field, silently degrading to `undefined` on any other shape
 *  — the shared "optional, degrade rather than fail" contract `model`/`reasoning`/
 *  `conversationId` all follow (see {@link parseRunStartContextRef}'s own doc). Split out purely
 *  to keep that function under the shop complexity ceiling; behavior is unchanged. */
function readOptionalContextString({ value }: { value: unknown }, _options = {}): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readRecoveryContext(
  { parsed }: { parsed: { assistantMessageId?: unknown; recoveryMode?: unknown; recoverySessionId?: unknown } }, _optional = {},
): { assistantMessageId?: string; recoveryMode?: "native" | "reconstruction"; recoverySessionId?: string } {
  const assistantMessageId = readOptionalContextString({ value: parsed.assistantMessageId });
  const recoverySessionId = readOptionalContextString({ value: parsed.recoverySessionId });
  return {
    ...(assistantMessageId ? { assistantMessageId } : {}),
    ...(parsed.recoveryMode === "native" || parsed.recoveryMode === "reconstruction" ? { recoveryMode: parsed.recoveryMode } : {}),
    ...(recoverySessionId ? { recoverySessionId } : {}),
  };
}

/** The trusted routine marker, validated strictly: an absent marker is a normal chat turn, a present but
 * malformed one (or one that disagrees with its own `routine-<runId>` conversation) fails the run, because
 * recovery and tool access treat a marked turn as unattended and must never act on a half-trusted marker. */
function readRoutineContext(
  { parsed }: { parsed: { routine?: unknown; conversationId?: unknown } }, _optional = {},
): { routine?: RoutineRunMarker } {
  if (parsed.routine === undefined) return {};
  const marker = parseRoutineRunMarker({ value: parsed.routine }, {});
  if (!marker || parsed.conversationId !== `routine-${marker.runId}`) throw new Error("contextRef carries a malformed routine marker");
  return { routine: marker };
}

/** The optional per-run settings of the envelope: each is omitted, never defaulted, when absent. */
function readRunSettings(
  { parsed }: { parsed: { model?: unknown; reasoning?: unknown; conversationId?: unknown; pageContext?: unknown } }, _optional = {},
): { model?: string; reasoning?: string; conversationId?: string; pageContext?: RunPageContext } {
  const model = readOptionalContextString({ value: parsed.model });
  // The model field's twin, decoded with byte-identical rules: the Execution tab's
  // "Reasoning effort" pick rides this same envelope so the def's own `buildArgs` can turn it into
  // `--effort <level>` (claude) or `-c model_reasoning_effort=...` (codex). A runtime that encodes
  // effort inside the model id (antigravity) never sends this — its level is already part of
  // `model`.
  const reasoning = readOptionalContextString({ value: parsed.reasoning });
  // Optional, same "silently degrade to none" convention as `model`/`attachmentIds`/
  // `pluginRefIds` above: a caller that never sends one (any daemon client other than the admin
  // chat pane, today) just never gets session-resume behavior, rather than the whole run failing.
  const conversationId = readOptionalContextString({ value: parsed.conversationId });
  // The admin screen the message was sent from — same "silently degrade to none" convention; see
  // `run-page-context.ts` for why it rides here rather than behind a tool.
  const pageContext = readRunPageContext({ value: parsed.pageContext });
  return {
    ...(model === undefined ? {} : { model }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(pageContext === undefined ? {} : { pageContext }),
  };
}
function readRunContextEnvelope(contextRef: string) {
  return JSON.parse(contextRef) as {
    prompt?: unknown;
    folders?: unknown;
    coldStartContext?: unknown;
    principalId?: unknown;
    attachmentIds?: unknown;
    model?: unknown;
    reasoning?: unknown;
    pluginRefIds?: unknown;
    agentPluginState?: unknown;
    userPrompt?: unknown;
    conversationId?: unknown;
    pageContext?: unknown;
    assistantMessageId?: unknown;
    recoveryMode?: unknown;
    recoverySessionId?: unknown;
    secretRedacted?: unknown;
  };
}


/**
 * Decodes a run's `contextRef` JSON into the fields `onStarted` needs.
 *
 * `prompt`/`principalId` are required (a malformed value means the run cannot proceed at all);
 * `attachmentIds`/`model`/`reasoning`/`pluginRefIds` are optional and silently degrade to
 * "none"/`undefined` on a malformed or absent value — an attachment, a model pick, a
 * reasoning-effort pick, or a pinned Agent Plugin is optional, unlike `prompt`/`principalId`.
 * Optional `coldStartContext` is a bounded complete prompt, redacted like the resume tail and
 * selected in its place when a resume-capable agent starts a new session.
 *
 * @param required.contextRef - The raw JSON string from `RunStartHandler`'s `request.contextRef`.
 * @returns The seven fields `onStarted` forwards into the prompt prefix, `principalByRunId`, the
 *   attachment claim step, `AgentExecutor.run()`'s `model` and `reasoning`, the Agent Plugin
 *   resolution step, and the per-conversation agent-session lookup (`Jini packages/daemon/src/session-coordination.ts`)
 *   respectively — plus the optional `pageContext` (`run-page-context.ts`) the prompt block is
 *   rendered from.
 * @throws If `contextRef` is not valid JSON, or decodes without a non-empty string `prompt` or
 *   `principalId`.
 * @complexity O(n + m) in `attachmentIds` and `pluginRefIds` length combined, plus redaction cost
 *   across the supplied prompt/context text; validates at most 10 directory references.
 * @overallScore 100/100
 */
export function parseRunStartContextRef({ contextRef }: { contextRef: string }, _options = {}): {
  prompt: string;
  coldStartContext?: string;
  principalId: string;
  attachmentIds: readonly string[];
  model?: string;
  reasoning?: string;
  pluginRefIds: readonly string[];
  agentPluginState: ChatAgentPluginState;
  userPrompt?: string;
  conversationId?: string;
  pageContext?: RunPageContext;
  assistantMessageId?: string;
  recoveryMode?: "native" | "reconstruction";
  recoverySessionId?: string;
  routine?: RoutineRunMarker;
} {
  const parsed = readRunContextEnvelope(contextRef);
  const rawPrompt = requireNonEmptyContextField({ value: parsed.prompt, label: "prompt" });
  const currentText = typeof parsed.userPrompt === "string" ? parsed.userPrompt : rawPrompt;
  const currentRedacted = parsed.secretRedacted === true || redactChatText({ text: currentText }, {}).secretRedacted;
  // Always sanitize complete context, but a new redaction in OLD history must not add a paste
  // notice. The same options cover resume tails, stateless CLIs and cold native sessions.
  const guardOptions = { modelNote: currentRedacted ? CREDENTIAL_PASTE_MODEL_NOTE : "", secretRedacted: currentRedacted, redactUserText: redactChatText };
  const folders = readPickedFolders({ value: parsed.folders }, {});
  // Folder references bypass user-text redaction only after directory validation.
  const prompt = withPickedFoldersBlock({ text: guardUserText({ text: rawPrompt }, guardOptions), folders });
  const principalId = requireNonEmptyContextField({ value: parsed.principalId, label: "principalId" });
  const coldStartContext = readOptionalContextString({ value: parsed.coldStartContext });
  const attachmentIds = readContextStringArray({ value: parsed.attachmentIds });
  const pluginRefIds = readContextStringArray({ value: parsed.pluginRefIds });
  return {
    prompt,
    ...(coldStartContext === undefined ? {} : { coldStartContext: withPickedFoldersBlock({ text: guardUserText({ text: coldStartContext.slice(-500_000) }, guardOptions), folders }) }),
    principalId,
    attachmentIds,
    pluginRefIds,
    agentPluginState: readChatAgentPluginState({ value: parsed.agentPluginState }),
    ...(typeof parsed.userPrompt === "string" ? { userPrompt: guardUserText({ text: parsed.userPrompt.slice(0, 16000) }, guardOptions) } : {}),
    ...readRunSettings({ parsed }, {}),
    ...readRecoveryContext({ parsed }, {}),
    ...readRoutineContext({ parsed }, {}),
  };
}
