import { toolMetadata } from '@jini-ai/chat/core/assistant-tool-metadata';
import { randomUUID } from "node:crypto";
import { MID_RUN_USER_MESSAGE_EVENT_NAME, questionAnswerLabel, questionAnswerText, SURFACE_QUESTION_META_KEY, type AcceptedChatInput } from '@jini-ai/chat/core';

import { accessApprovalDetails, buildConfirmationSurface, buildFormSurface, type SurfaceField } from "@jini-ai/ui/mcp-ui/surfaces";
import type { UIResourceUri } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
// The core catalog contract avoids a dependency on another feature’s declarations.
import { ToolInputError, createApprovalHandler, buildDomainRegistrations, decorateWithSchema, type AccessApprovalDescription, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { addCustomAnswerFields, customAnswerExchanges, mergeCustomAnswer, type CustomAnswerCall, ASK_CHOICE_INPUT_SCHEMA, askChoice, createAskChoiceTool, createAskChoiceAnswerTicketStore, type AskChoiceForm, type AskChoiceQuestion, type AskChoiceExchangeStore, type AskChoiceMessages, type AskChoicePresentation } from "@jini-ai/mcp/tools/ask-choice";

import { askChoiceToolResult } from "./ask-choice-ui-resource.js";
import { ASK_CHOICE_CUSTOM_ANSWER_COPY, withCustomAnswerReveal } from "./ask-choice-custom-answer.js";
import { requireAccessApprover } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { askOnce } from "@jini-ai/daemon/surface-exchanges";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

/**
 * @file A production tool that lets the assistant ask the administrator a real question — a single
 * choice, a multi-select, or both — through an interactive MCP-UI form, and block until they
 * answer.
 *
 * ## Why this exists
 *
 * A question embedded in prose is easy for an administrator to miss. The daemon's system overlay
 * names this tool as the way to request an observable decision, confirmation, or choice.
 *
 * ## Why this is a NEW tool rather than widening `assistant_demo_choices`
 *
 * `assistant_demo_choices` (`demo-choices-tool.ts`) always renders the same fixed "Basic/Pro/Team"
 * sample — its catalog entry deliberately marks `plan`/`extras` as "Set by the rendered form, never
 * by the model", because its whole point is a form whose content never varies, so a Playwright
 * check and its own round-trip tests can pin an exact shape. It cannot ask about anything real: the
 * model has no way to supply its own title or options. Widening its schema to accept model-supplied
 * content would break that fixed-shape contract for every existing consumer. This tool is new and
 * additive; `assistant_demo_choices` is untouched and keeps its role as the fixed-content proof that
 * the round trip itself works.
 *
 * Generic parsing, answer validation and ticket lifecycle are owned by
 * `@jini-ai/mcp/tools/ask-choice`; this adapter supplies Tovu policy and presentation.
 *
 * ## It writes nothing, deliberately
 *
 * Same posture as `demo-choices-tool.ts`: there are no domain writes a double submit could corrupt,
 * and no confirmation token, because there is nothing to confirm — this tool COLLECTS
 * a decision, it does not act on one. The action the administrator decided about is a separate,
 * ordinary tool call the model makes afterward, informed by what this tool returned.
 *
 * ## The fallback answer IS something to confirm, even though this tool writes nothing
 *
 * The paragraph above is true for the held-open path (`awaitAskChoiceSubmission`): the model is
 * blocked inside its own call for as long as the form is outstanding, so it never gets a turn to
 * call this tool again before the real answer arrives. The no-`emitSurface` fallback breaks that
 * premise — that call RETURNS immediately with "nothing has been answered yet," and the model is
 * free to call `assistant_ask_choice` again right away with whatever `choice`/`selections` it
 * likes. An answer-shaped second call alone is not evidence the administrator answered a form.
 *
 * So the fallback path mints its own single-use, principal-bound, TTL-limited ticket
 * (`ASK_CHOICE_ANSWER_TICKET_PARAM`) the moment it renders a form with no exchange to open — the
 * second-call guard the model cannot mint for itself. The ticket rides home in the form's
 * `baseParams`, which `@jini-ai/ui`'s `buildFormSurface`
 * renders into the surface's HTML and merges into whatever the form posts back — never into this
 * call's own `modelText`, so the model never reads it from its own result (the daemon's
 * `splitToolResultSurfaces` withholds the UI resource from model context regardless). A "second
 * call" is now only accepted when it carries a ticket that matches an outstanding, unconsumed one
 * minted for the same principal; anything else — no ticket, an unknown one, an expired one, a
 * replayed one — is refused with a `ToolInputError`, not reported as `submitted: true`.
 */

/** The tool id, shared by the catalog, the handler, and the surface's own callback target. */
export const ASK_CHOICE_TOOL_ID = "assistant_ask_choice";

/**
 * Carries the fallback path's answer ticket in the rendered form's callback params.
 *
 * Deliberately NOT {@link SURFACE_EXCHANGE_ID_PARAM}: that name is `mcp-ui-tool-calls-route.ts`'s
 * OWN shape discriminator — a callback carrying it is routed to a Shape-1 exchange delivery
 * (`surfaceExchanges.deliver`), which would look for a live `SurfaceExchange` that was never
 * opened (the fallback exists precisely because there was no `emitSurface` to open one with) and
 * reject with 409 before this handler's second call ever ran. This ticket needs the OTHER shape —
 * an ordinary second tool call (ADR-053 Decision 3) — so it rides under a name that route does not
 * recognize.
 */
export const ASK_CHOICE_ANSWER_TICKET_PARAM = "__askChoiceAnswerTicket";

/** How long a fallback-path ticket may sit unredeemed. Mirrors `@jini-ai/daemon/surface-exchanges`'s own
 *  `DEFAULT_SURFACE_IDLE_TTL_MS` — long enough for a human to read a dialog and decide, short
 *  enough that a ticket from an abandoned form cannot be redeemed later out of scrollback. */
const ASK_CHOICE_TICKET_TTL_MS = 5 * 60 * 1000;

/** Returned to the model in place of `submitted: true` when a "second call" cannot be matched to
 *  an outstanding ticket. Deliberately says WHAT to do, not just what went wrong — the failure
 *  mode this guards is the model fabricating an answer, so the correction is "ask again for real
 *  and wait," not a retryable shape fix. */
const ASK_CHOICE_FORGED_ANSWER_MESSAGE =
  "assistant_ask_choice: this answer does not match a form that is currently outstanding for this " +
  "administrator — there is no such ticket, it already expired, or it was already used. The " +
  "administrator's answer can only arrive by them submitting a real rendered form; never set " +
  "'choice' or 'selections' yourself. If a decision is still needed, call assistant_ask_choice " +
  "again with the question and wait for the real response.";

// Typed MCP validates the published descriptor before the domain normalizer can run. Extend the
// shared schema at this adapter boundary; the gate still owns aliases and refuses mixed shapes.
const askChoiceOptionSchema = {
  ...ASK_CHOICE_INPUT_SCHEMA.properties.options.items,
  properties: {
    ...ASK_CHOICE_INPUT_SCHEMA.properties.options.items.properties,
    id: ASK_CHOICE_INPUT_SCHEMA.properties.options.items.properties.value,
  },
};
const askChoiceOptionsSchema = { ...ASK_CHOICE_INPUT_SCHEMA.properties.options, items: askChoiceOptionSchema };
const askChoiceFlatTitleSchema = { required: ["title", "options"] };
const askChoiceInputSchema = {
  ...ASK_CHOICE_INPUT_SCHEMA,
  anyOf: [...ASK_CHOICE_INPUT_SCHEMA.anyOf, askChoiceFlatTitleSchema],
  properties: {
    ...ASK_CHOICE_INPUT_SCHEMA.properties,
    title: { type: "string", minLength: 1, description: "Card title; also the question when question is omitted." },
    label: { type: "string", minLength: 1, description: "Flat options label; defaults to question, then title." },
    allowCustom: { type: "boolean", description: "Adds a 'Something else' choice with a text box. Defaults to true; pass false only when no other answer makes sense." },
    options: askChoiceOptionsSchema,
    singleSelect: {
      ...ASK_CHOICE_INPUT_SCHEMA.properties.singleSelect,
      properties: { ...ASK_CHOICE_INPUT_SCHEMA.properties.singleSelect.properties, options: askChoiceOptionsSchema },
    },
    multiSelect: {
      ...ASK_CHOICE_INPUT_SCHEMA.properties.multiSelect,
      properties: { ...ASK_CHOICE_INPUT_SCHEMA.properties.multiSelect.properties, options: askChoiceOptionsSchema },
    },
  },
};

export const askChoiceAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: ASK_CHOICE_TOOL_ID,
    description:
      "Asks the administrator a real question through an interactive form in the chat pane, and " +
      "blocks until they answer — a single choice (radio buttons), a multi-select (checkboxes), or " +
      "both. Call this for missing information or a choice needed to complete the request. " +
      "Answer direct questions in words first, including what a key or token is and why it is needed. Do not turn a request for an explanation into a choice card. " +
      "Do not use it to reconfirm ordinary writes, overwrites, publishing, commits or reversible trash. " +
      "Only permanent deletes, sends to real people, and changes to the assistant's own privacy, " +
      "instructions or permission level need confirmation; their tools provide the confirmation card. " +
      "Do not add a second confirmation question before those cards. " +
      "Do not describe the options in prose and wait for a reply instead: the " +
      "administrator has no reliable way to notice a question was asked that way. Supply {question, title?, options: [{label, value?, id?, description?}], multiple?: boolean}; title can replace question. Use value or id, never both; the value defaults to label. Option descriptions are included in the visible option label. The card adds a 'Something else' choice with a text box; its answer arrives as freeText. Pass allowCustom: false only when no answer outside your options makes sense. Nested title/singleSelect/multiSelect remains a legacy alias. Supply the question " +
      "and every option yourself — nothing here is pre-filled.",
    sideEffects: "none",
    authorization: { permission: "admin.assistant.use" },
    inputSchema: askChoiceInputSchema,
  },
];

/** This wiring layer's own risk classification — see the kit for why it is independent of the catalog. */
export const askChoiceDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  // -> buildFormSurface / a string-and-array echo. No repo, no command gateway, no outbox, no bus.
  [ASK_CHOICE_TOOL_ID, "none"],
]);

const CATALOG_BY_ID = new Map(askChoiceAgentToolCatalog.map((entry) => [entry.name, entry]));

/** Builds the field list `buildFormSurface` renders, from the model's parsed input. */
function buildAskChoiceFields(parsed: AskChoiceQuestion, { customAnswer = false }: { customAnswer?: boolean } = {}): SurfaceField[] {
  const fields: SurfaceField[] = [];
  if (parsed.singleSelect) {
    fields.push({
      kind: "enum",
      name: "choice",
      label: parsed.singleSelect.label,
      presentation: "radio",
      required: true,
      options: parsed.singleSelect.options,
    });
  }
  if (parsed.multiSelect) {
    fields.push({
      kind: "multi-enum",
      name: "selections",
      label: parsed.multiSelect.label,
      ...(parsed.multiSelect.hint === undefined ? {} : { hint: parsed.multiSelect.hint }),
      options: parsed.multiSelect.options,
      ...(parsed.multiSelect.value ? { value: [...parsed.multiSelect.value] } : {}),
    });
  }
  return customAnswer ? addCustomAnswerFields({ fields, copy: ASK_CHOICE_CUSTOM_ANSWER_COPY }) : fields;
}

/** Builds the form with Tovu's resource identity, labels, radio/checklist layout and app metadata.
 * Cancel posts back rather than just closing the dialog: a silent close would strand the agent's
 * blocked call until the TTL expires. The package supplies either exchange correlation or the
 * single-use answer ticket in baseParams; these are mutually exclusive.
 */
function buildAskChoiceFormSurface(
  { toolName, principalId, question: parsed, baseParams }: Omit<AskChoiceForm, "cancelParams">,
  { cancelParams, customAnswer = false }: Pick<AskChoiceForm, "cancelParams"> & { customAnswer?: boolean } = {},
): ReturnType<typeof buildFormSurface> {
  const uri: UIResourceUri = `ui://tovu/ask-choice/${principalId}/${Date.now()}`;
  return buildFormSurface({
    uri,
    title: parsed.title,
    ...(parsed.description === undefined ? {} : { description: parsed.description }),
    submitLabel: parsed.submitLabel ?? "Submit",
    toolName,
    ...choiceActionButtons({ question: parsed, baseParams }),
    fields: buildAskChoiceFields(parsed, { customAnswer }),
    cancel: cancelParams ? { label: parsed.actions ? "Skip" : "Cancel", toolName, params: cancelParams } : { label: "Cancel" },
    app: { appName: "tovu-ask-choice", appVersion: "1" },
    preferredFrameSize: ["100%", "420px"],
  });
}

/** The question's own actions: the first rides on Submit, the rest become extra submit buttons. */
function choiceActionButtons(
  { question, baseParams }: { question: Pick<AskChoiceForm["question"], "actions">; baseParams: AskChoiceForm["baseParams"] },
  _options = {},
) {
  return {
    baseParams: { ...baseParams, ...(question.actions?.[0] ? { __choiceAction: question.actions[0].id } : {}) },
    additionalSubmitActions: question.actions?.slice(1).map(action => ({ id: action.id, label: action.label, params: { __choiceAction: action.id } })) ?? [],
  };
}

/** The card renderer for one call; with a call it adds "Something else" and records the shown question.
 * Fallback-ticket forms never get it: a ticket answer is checked against the listed options only.
 * @complexity O(n) in offered options plus the rendered length.
 */
function askChoiceFormRenderer({ call }: { call: CustomAnswerCall | undefined }, _options = {}): AskChoicePresentation["render"] {
  return (form, { cancelParams } = {}) => {
    const customAnswer = call !== undefined && !Object.hasOwn(form.baseParams, ASK_CHOICE_ANSWER_TICKET_PARAM);
    if (call) call.question = form.question;
    const ui = buildAskChoiceFormSurface(form, { ...(cancelParams ? { cancelParams } : {}), customAnswer });
    return customAnswer ? withCustomAnswerReveal({ ui }) : ui;
  };
}

const askChoiceMessages: AskChoiceMessages = {
  forgedAnswer: ASK_CHOICE_FORGED_ANSWER_MESSAGE,
  pending: "A question has been shown to the administrator. NOTHING HAS BEEN ANSWERED YET. Their " +
    "answer arrives only if they submit that form, which sends it itself. You cannot fill " +
    "it in yourself: tell them the form is open and wait.",
  noAnswer: "The administrator did not provide an answer. Do not assume any answer.",
  submitted: "Tell the administrator what you understood from their answer, in plain language, before proceeding.",
  typed: "The administrator answered in their own words instead of picking one of the options. Treat 'freeText' as " +
    "what they said, not as a selection: none of the options you offered was chosen. Say what you understood " +
    "before acting on it, and ask again if it is ambiguous.",
  expired: "The administrator did not respond before the form expired. Do not assume any answer. Do not retry this question or reopen its form automatically. Tell the administrator it expired and no answer was received, then wait for a new explicit request.",
  abandoned: "The form was dismissed because the run ended. Do not assume any answer.",
  cancelled: "The administrator cancelled the form without answering. Do not assume any answer.",
};

/** Normalize Tovu chat option spellings before Jini's closed-schema gate. The installed choice
 * renderer shows labels only, so option descriptions are folded into visible labels.
 * Dual id/value spellings are refused even when equal, as with region ids.
 * @returns The same option when already canonical (so no false "normalized" note), else a copy,
 * leaving malformed values for the shared parser to reject.
 * @throws ToolInputError when id and value coexist.
 * @complexity O(k) time/space in one option's keys; no I/O or caller mutation.
 */
function normalizeAskChoiceOption({ option }: { option: unknown }, _options = {}): unknown {
  if (typeof option !== "object" || option === null || Array.isArray(option)) return option;
  const record = option as Record<string, unknown>;
  if (Object.hasOwn(record, "id") && Object.hasOwn(record, "value")) {
    throw new ToolInputError({ message: "Conflicting option inputs 'id' and 'value'. Send only 'value'." });
  }
  if (Object.hasOwn(record, "value") && !Object.hasOwn(record, "description")) return option;
  const { id, description, ...rest } = record;
  const label = visibleOptionLabel({ label: record.label, description });
  // Keep the original label as the default submitted value; display copy is never an answer id.
  const value = submittedOptionValue({ record, id });
  return { ...rest, label, value };
}

function submittedOptionValue({ record, id }: { record: Record<string, unknown>; id: unknown }, _options = {}): unknown {
  if (Object.hasOwn(record, "id")) return id;
  return Object.hasOwn(record, "value") ? record.value : record.label;
}


/** Render option consequences through the installed label-only choice contract. O(text length). */
function visibleOptionLabel({ label, description }: { label: unknown; description: unknown }, _options = {}): unknown {
  if (description === undefined) return label;
  if (typeof description !== "string") throw new ToolInputError({ message: "Option description must be text. Fold the consequence into the label." });
  if (typeof label !== "string" || !description.trim()) return label;
  return `${label} — ${description.trim()}`;
}

/** Apply the option alias to one select, retaining malformed shapes for ordinary validation.
 * @complexity O(n) time/space in the select's option data; no effects.
 */
function normalizeAskChoiceSelect({ select }: { select: unknown }, _options = {}): unknown {
  if (typeof select !== "object" || select === null || Array.isArray(select)) return select;
  const record = select as Record<string, unknown>;
  if (!Array.isArray(record.options)) return select;
  const options = record.options.map(option => normalizeAskChoiceOption({ option }));
  if (options.every((option, index) => option === (record.options as unknown[])[index])) return select;
  return { ...record, options };
}

/** Preserve the shared flat parser's checks before consuming question/multiple into nested fields.
 * @throws ToolInputError for malformed question text or a non-boolean multiple flag.
 * @complexity O(q) time/space for trimming q question characters; no effects.
 */
function validateFlatAskChoiceInput({ input }: { input: Record<string, unknown> }, _options = {}) {
  if (input.question !== undefined && (typeof input.question !== "string" || !input.question.trim())) {
    throw new ToolInputError({ message: "assistant_ask_choice: 'question' must be a non-empty string." });
  }
  if (input.multiple !== undefined && typeof input.multiple !== "boolean") {
    throw new ToolInputError({ message: "assistant_ask_choice: 'multiple' must be a boolean." });
  }
}

/** Map flat options to the shared parser's nested contract, keeping a distinct card title.
 * @throws ToolInputError for malformed flat fields or ambiguous flat/nested questions.
 * @complexity O(k) time/space in the top-level keys; no effects.
 */
function normalizeLegacyAskChoiceInput({ input }: { input: Record<string, unknown> }, _options = {}) {
  if (!Object.hasOwn(input, "options")) return { input, notes: [] };
  if (Object.hasOwn(input, "singleSelect") || Object.hasOwn(input, "multiSelect")) {
    throw new ToolInputError({ message: "assistant_ask_choice: options is ambiguous with singleSelect/multiSelect. Send either flat options or explicit select fields." });
  }
  validateFlatAskChoiceInput({ input });
  const { options, label, question, multiple, ...rest } = input;
  const field = multiple === true ? "multiSelect" : "singleSelect";
  return { input: { ...rest, title: input.title ?? question, [field]: { label: label ?? question ?? input.title, options } },
    notes: [`options→${field}.options`, `label/title/question→${field}.label`] };
}

/** Extend the existing domain hook, keeping question parsing and answer security in Jini.
 * @returns Canonical input and value-free notes, with legacy title/options still supported.
 * @throws ToolInputError for mixed questions or conflicting option selectors.
 * @complexity O(n) time/space in supplied option data; no effects.
 */
function normalizeAskChoiceInput({ input }: { input: Record<string, unknown> }, _options = {}) {
  const normalized = { ...input };
  const notes: string[] = [];
  for (const field of ["options", "singleSelect", "multiSelect"]) {
    if (!Object.hasOwn(input, field)) continue;
    const select = field === "options" ? { options: input.options } : input[field];
    const mapped = normalizeAskChoiceSelect({ select });
    normalized[field] = field === "options" ? (mapped as { options: unknown }).options : mapped;
    if (mapped !== select) notes.push(`${field}: options normalized`);
  }
  const legacy = normalizeLegacyAskChoiceInput({ input: normalized });
  return { input: legacy.input, notes: [...notes, ...legacy.notes] };
}

/** Adapt the host's expiry-aware exchange port; Jini owns the choice lifecycle. */
function askChoiceExchanges({ surfaces }: { surfaces: AssistantSurfaceDeps }, _options = {}): AskChoiceExchangeStore {
  return {
    open: ({ toolId, principalId, emit }) => {
      const exchange = surfaces.surfaceExchanges.open({ binding: { toolId, principalId }, emit: (emission) => emit({
        emission: { channel: "mcp-ui", payload: { resource: emission.payload["resource"] } },
      }) });
      // Adapt the one-shot port through Jini's expiry-aware helper. Rendering may outlast the TTL;
      // askOnce returns the terminal answer in that race while transport failures still propagate.
      let answer: Awaited<ReturnType<typeof askOnce>>;
      return {
        id: exchange.id,
        send: async ({ emission }) => { answer = await askOnce({ exchange, emission }); },
        receive: async () => answer,
        close: () => exchange.close({}),
      };
    },
  };
}
function createAskChoiceToolFactory(pendingQuestions: ReturnType<typeof createAskChoiceAnswerTicketStore>, surfaceExchanges: ReturnType<typeof askChoiceExchanges>) {
  return ({ call }: { call: CustomAnswerCall | undefined }) => createAskChoiceTool({
    toolId: ASK_CHOICE_TOOL_ID,
    description: askChoiceAgentToolCatalog[0]!.description,
    permission: "admin.assistant.use",
    pendingQuestions,
    surfaceExchanges: call ? customAnswerExchanges({ exchanges: surfaceExchanges, call }) : surfaceExchanges,
    presentation: { render: askChoiceFormRenderer({ call }), buildResult: askChoiceToolResult },
    messages: askChoiceMessages,
    policy: {
      // Core ToolExecutor checks the registration's permission before invoking this handler.
      // Its context intentionally has no authorization escape hatch; retain that single gate.
      authorize: () => undefined,
      inputError: ({ message }) => new ToolInputError({ message }),
      shapeError: ({ message, toolId }) => decorateWithSchema({ message, toolId, catalog: CATALOG_BY_ID }),
    },
  });
}


/**
 * Builds this tool's registration, binding Tovu's policy/presentation to the package handler.
 * The generic parser, answer validation and ticket lifecycle live at `@jini-ai/mcp/tools/ask-choice`.
 *
 * The same exchange store must be mounted by `registerMcpUiToolCallsRoute`, or submitted forms
 * reach nothing. One fallback ticket store spans calls for this registration; daemon restart
 * discards pending tickets and requires a fresh form, the fail-closed direction.
 * Ticket consumption precedes binding checks so a probed or replayed ticket is indistinguishable
 * from one that never existed. Tickets bind answers to the displayed options and principal.
 * Typed prose returns as `freeText`, never as a fabricated selection; an explicit empty checklist
 * is a real answer. Cancel must post back so the held-open call is not stranded until expiry.
 *
 * @param required._routeDeps - Unused; present because domain builders share one signature.
 * @param required.surfaces - The exchange store shared with the callback route.
 * @returns A single registration.
 * @complexity O(1) wiring; rendering/validation scales with offered options and schema size.
 */
export function buildAskChoiceRegistrations(
  { surfaces }: { _routeDeps: unknown; surfaces: AssistantSurfaceDeps },
  _optional: Record<string, never> = {},
): ToolRegistration[] {
  // Boot-owned and shared across calls, never across registration builds or daemon restarts.
  const pendingQuestions = createAskChoiceAnswerTicketStore({
    now: () => Date.now(),
    newTicketId: () => randomUUID(),
    ttlMs: ASK_CHOICE_TICKET_TTL_MS,
  });
  const surfaceExchanges = askChoiceExchanges({ surfaces });
  const toolFor = createAskChoiceToolFactory(pendingQuestions, surfaceExchanges);
  // Construction is O(1); a call with "Something else" gets its own state, the stores stay shared.
  const tool = toolFor({ call: undefined });
  const handlers: Record<string, ToolHandler> = {
    [ASK_CHOICE_TOOL_ID]: async (ctx, { emitSurface } = {}) => {
      const allowCustom = (ctx.input as { allowCustom?: unknown } | null)?.allowCustom !== false;
      const call: CustomAnswerCall | undefined = allowCustom ? { split: {} } : undefined;
      const result = await toolFor({ call }).handler({ ctx: {
        principalId: ctx.principal.id,
        input: ctx.input,
        signal: ctx.signal,
        ...(emitSurface ? { emitSurface: ({ emission }) => emitSurface(emission) } : {}),
      } });
      return call ? mergeCustomAnswer({ result, split: call.split, note: ASK_CHOICE_CUSTOM_ANSWER_COPY.withPicksNote }) : result;
    },
  };
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "ask-choice",
    catalogModule: "assistant/ask-choice-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    inputNormalizers: {
      [ASK_CHOICE_TOOL_ID]: normalizeAskChoiceInput,
    },
    derivedRisk: askChoiceDerivedRisk,
  }).map(registration => ({ ...registration, invocationSchema: {
    ...tool.invocationSchema,
    anyOf: [...tool.invocationSchema.anyOf, askChoiceFlatTitleSchema],
    properties: { ...tool.invocationSchema.properties, ...askChoiceInputSchema.properties },
  } }));
}

/** Ask the same principal-bound choice exchange through the common fresh-access lifecycle.
 * The form keeps its checkbox/actions and transcript receipt; no preference is written here.
 * @throws ToolInputError when the active person cannot be verified or the disclosure is too large.
 * @complexity O(m + s) disclosure space for m matches and s selections, plus bounded identity reads.
 */
export async function askAgentPluginChoice(
  required: {
    surfaces: ChatDeleteSurfaceDeps; principalId: string; emitSurface: import('@jini-ai/core').SurfaceEmitter;
    signal: AbortSignal; matches: readonly { id: string; name: string; why: string }[];
    workspaceId: string; conversationId: string; preferenceRevisionSeq: number; selected: readonly string[];
  }, _options = {},
): Promise<{ action: 'use' | 'skip' | 'auto'; selected: readonly string[] }> {
  const { surfaces, principalId, signal, emitSurface, matches, selected, workspaceId, conversationId, preferenceRevisionSeq } = required;
  const input = { matches, selected, workspaceId, conversationId, preferenceRevisionSeq };
  const skipped = { action: 'skip' as const, selected: [] as readonly string[] };
  let accepted: { action: 'use' | 'auto'; selected: readonly string[] } | undefined;
  const handler = createApprovalHandler({
    // Jini detaches this input before any identity lookup or human wait.
    prepare: async ({ ctx }) => ctx.input as typeof input,
    describe: ({ prepared }) => {
      const scope = { personId: principalId, siteId: prepared.workspaceId, chatId: prepared.conversationId };
      const access: AccessApprovalDescription = { resources: [
        { id: 'agent-plugins:chat', label: 'Matching plugins', scope, previous: prepared.selected,
          proposed: { checkedPluginsOnly: prepared.matches }, revision: null },
        { id: 'core.interface.chatAgentPlugins', label: "Don't ask again", scope: { personId: principalId, siteId: prepared.workspaceId },
          previous: 'ask', proposed: { use: 'ask', auto: 'auto' }, revision: String(prepared.preferenceRevisionSeq) },
      ] };
      const question: AskChoiceQuestion = { title: 'Agent plugins',
        description: "Use these installed plugins for this chat? Don't ask again sets your Agent Plugins preference to Auto for this site.", submitLabel: 'Use',
        multiSelect: { label: 'Matching plugins', value: prepared.matches.map(match => match.id),
          options: prepared.matches.map(match => ({ value: match.id, label: `${match.name} — ${match.why}` })) },
        actions: [{ id: 'use', label: 'Use' }, { id: 'auto', label: "Don't ask again" }],
      };
      return { kind: 'access', ask: true, access, description: { access, question, matches: prepared.matches } };
    },
    askHuman: async ({ description }) => {
      const verify = () => requireAccessApprover({ surfaces, principalId, toolId: ASK_CHOICE_TOOL_ID, access: description.access });
      await verify();
      const answer = await askAutomaticPluginAccess({ surfaces, principalId, signal, emitSurface, ...description });
      // Only validated form actions can change policy. Typed/model-authored replies mean Skip.
      if (answer.submitted !== true || !Array.isArray(answer.selections) || (answer.action !== 'use' && answer.action !== 'auto')) {
        await emitPluginChoiceReceipt({ answer, emitSurface });
        return { confirmed: false, reason: 'declined' };
      }
      await verify();
      accepted = { action: answer.action, selected: answer.selections as string[] };
      await emitPluginChoiceReceipt({ answer, emitSurface });
      return { confirmed: true };
    },
    run: async () => accepted!,
    notConfirmed: () => skipped,
  });
  // This preflight has no model tool invocation. These coordinates correlate its existing
  // logical chat; authority comes only from the active-person port and the domain writers.
  return await handler({ executionId: `agent-plugins:${input.conversationId}`, principal: { id: principalId },
    run: { id: input.conversationId }, input, signal }) as Awaited<ReturnType<typeof askAgentPluginChoice>>;
}

/** Preserve the existing form, receipt correlation and offered-option validator under approval.
 * @complexity O(m + s) for offered matches and selections; one principal-bound exchange.
 */
async function askAutomaticPluginAccess({ surfaces, principalId, emitSurface, signal, question, matches, access }: {
  surfaces: AssistantSurfaceDeps; principalId: string; emitSurface: import('@jini-ai/core').SurfaceEmitter;
  signal: AbortSignal; question: AskChoiceQuestion; matches: readonly { id: string; name: string }[];
  access: AccessApprovalDescription;
}, _options = {}): Promise<Record<string, unknown>> {
  const exchange = askChoiceExchanges({ surfaces }).open({ toolId: ASK_CHOICE_TOOL_ID, principalId, emit: ({ emission }) => emitSurface(emission) });
  // Consent has no model tool call. Keep its display question and answer in the existing transcript
  // receipt path, keyed by the actual resource, so refresh cannot revive its buttons.
  const displayQuestion = { title: question.title, options: matches.map(match => ({ value: match.id, label: match.name })) };
  let surfaceUri: string | undefined;
  const answer = await askChoice({ exchange, question, toolId: ASK_CHOICE_TOOL_ID, principalId, signal, messages: askChoiceMessages,
    presentation: { render: (input, options = {}) => {
      const ui = buildAutomaticPluginAccessSurface({ ...input, access }, options);
      surfaceUri = ui.resource.uri;
      return { ...ui, resource: { ...ui.resource, _meta: { ...ui.resource._meta, [SURFACE_QUESTION_META_KEY]: displayQuestion } } };
    } },
  });
  return { ...answer, exchangeId: exchange.id, surfaceUri, displayQuestion };
}

/** Keep the existing checklist layout while using the common human-only, visible-dwell controls.
 * Fixed access coordinates remain available in a collapsed disclosure above the choices.
 * @complexity O(m) markup for m offered matches; the common renderer owns click security.
 */
function buildAutomaticPluginAccessSurface(
  { toolName, principalId, question, baseParams, access }: Omit<AskChoiceForm, 'cancelParams'> & { access: AccessApprovalDescription },
  { cancelParams }: Pick<AskChoiceForm, 'cancelParams'> = {},
): ReturnType<typeof buildConfirmationSurface> {
  const select = question.multiSelect!;
  return buildConfirmationSurface({
    uri: `ui://tovu/ask-choice/${principalId}/${Date.now()}` as UIResourceUri,
    title: question.title, description: question.description,
    detailDisclosure: { label: 'Access details', details: accessApprovalDetails({ access }) },
    choicesLabel: select.label,
    choices: select.options.map(option => ({ id: option.value, label: option.label, checked: true })),
    choicesParam: 'selections',
    confirm: { label: 'Use', toolName, params: { ...baseParams, __choiceAction: 'use' } },
    alternatives: [{ id: 'auto', label: "Don't ask again", toolName, params: { ...baseParams, __choiceAction: 'auto' } }],
    cancel: { label: 'Skip', toolName, params: cancelParams ?? {} },
    text: { done: 'Response received.' },
    app: { appName: 'tovu-ask-choice', appVersion: '1' }, preferredFrameSize: ['100%', '420px'],
  });
}

/** Record one real answer against its card; no copy of the offered plugin guidance is persisted.
 * @complexity O(s) selected labels; one existing transcript emission, no settings writes.
 */
async function emitPluginChoiceReceipt({ answer, emitSurface }: {
  answer: Record<string, unknown>; emitSurface: import('@jini-ai/core').SurfaceEmitter;
}, _options = {}): Promise<void> {
  const displayQuestion = answer.displayQuestion as { title: string; options: { value: string; label: string }[] };
  const answerText = questionAnswerText({ answer, input: displayQuestion });
  if (typeof answer.surfaceUri !== 'string' || answerText === undefined) return;
  const receipt: AcceptedChatInput = { id: `answer:${answer.exchangeId}`, surfaceUri: answer.surfaceUri, answerText,
    text: questionAnswerLabel({ input: displayQuestion, text: answerText }) };
  await emitSurface({ channel: MID_RUN_USER_MESSAGE_EVENT_NAME, payload: { ...receipt } });
}
