/**
 * @file `requireHumanConfirm` — the one call a tool makes to ask the human "do this?" before a
 * privileged, outward, paid or irreversible action (F2/F3).
 *
 * Not a new confirmation mechanism: it is the held-open MCP-UI exchange every confirmed tool already
 * uses (`webhooks_delete_subscription`, `media_trash_asset`, ...), packaged so a new gate is a few
 * lines instead of the ~50 each of those repeats — the missing-emitter refusal, the exchange, the
 * `buildConfirmationSurface` dialog, the abort wiring and the fail-closed classification. The click
 * still reaches the parked call through `mcp-ui-tool-calls-route.ts`, so every `toolId` passed here
 * must be on `MCP_UI_REDEEMABLE_TOOL_IDS`; `mcp-ui-allowlist-completeness.test.ts` scans for calls
 * to this function the same way it scans for `surfaceExchanges.open(...)`.
 *
 * The click carries only `decision` (plus the exchange id). Everything the action runs with was
 * fixed before the dialog was drawn and is exactly what the dialog names, so the human agrees to
 * the action on screen, not to whatever a later model turn supplies.
 * The generic prepare/ask/run handler and its ordering rationale live in Jini/core/src/registration-kit.ts;
 * Tovu keeps the surface exchange, allowlist, dialog wording and fail-closed confirmation policy here.
 */
import { requireHumanConfirm as daemonRequireHumanConfirm, HUMAN_CONFIRM_CHOICE_PARAM, type HumanConfirmOutcome, approvalToolHandler as daemonApprovalToolHandler } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import type { ChatDeleteSurfaceDeps, HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { requireChatDeleteGrant } from "./chat-delete-grant.js";
import { MARKUP_REVIEW_RESPONSE_ID, nativeToolMetadata } from './tool-metadata/index.js';
import { type HumanConfirmer } from "@jini-ai/core";
import { type ToolExecutionContext, type ToolExecutionOptions, type ToolHandler } from "@jini-ai/core";
import { accessApprovalDetails, buildConfirmationSurface } from "@jini-ai/ui/mcp-ui/surfaces";
import type { SurfaceDetail } from "@jini-ai/core/contracts/cards";
import type { UIResourceUri } from "@jini-ai/core/contracts/site/protocol-mcp-ui";

import {
  SURFACE_EXCHANGE_ID_PARAM,
} from "@jini-ai/daemon/surface-exchanges";
import type { HumanConfirmSpec, HumanConfirmAlternative } from "@jini-ai/core/contracts/site/human-confirm";

// These actions disclose the exact access change or outbound destination in host-owned words.
const FIXED_APPROVAL_COPY = new Set([
  "dns_replace_nameservers",
  "identity_api_key_revoke", "identity_api_key_create_principal", "identity_policy_add_permission",
  "assistant_test_saved_provider_connection", "settings_remove_definition",
]);

/**
 * Shows the confirmation dialog and waits for the human's answer.
 *
 * @throws {ToolInputError} `<errorCode>_NO_CONFIRMATION_CHANNEL` when the call has no
 *   `emitSurface` (a headless run): no human can be asked, so nothing runs.
 * @returns Fail-closed: only an explicit confirm click is `{ confirmed: true }`.
 * @complexity O(d) card rendering time/space for d detail bytes, two injected grant reads for
 * permanent-delete tools, plus the wait for the human.
 */
export async function requireHumanConfirm(
  { ctx, surfaces, spec }: { ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; spec: HumanConfirmSpec },
  options: ToolExecutionOptions = {},
): Promise<HumanConfirmOutcome> {
  // Shorthand `{ toolId }` on purpose: the allowlist completeness scan resolves the `toolId` of
  // each `requireHumanConfirm` CALL instead, and skips this parameterised open.
  const fixed = FIXED_APPROVAL_COPY.has(spec.toolId);
  const context = fixed ? { ...ctx, assistantApproval: undefined } : ctx;
  const { emitSurface } = options;
  // A run lease has no idle deadline. Use the exchange store's ordinary timed emitter for
  // these actions. The existing confirmer still closes the exchange on the run's abort signal.
  const timedOptions = fixed && emitSurface ? { ...options, emitSurface: (emission: Parameters<typeof emitSurface>[0]) => emitSurface(emission) } : options;
  return daemonRequireHumanConfirm({ ctx: context, surfaces, spec, requireDeleteGrant: requireChatDeleteGrant, render: renderHumanConfirmation }, timedOptions);
}

/** Uses an exchange-only response identifier so the originating writer cannot be called by a card. */
export function confirmMarkupReview(
  { ctx, surfaces, target, details }: {
    ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; target: string; details: readonly SurfaceDetail[];
  },
  options: ToolExecutionOptions = {},
): Promise<HumanConfirmOutcome> {
  return requireHumanConfirm({ ctx, surfaces, spec: {
    toolId: MARKUP_REVIEW_RESPONSE_ID,
    errorCode: "MARKUP_REVIEW",
    title: "Save these script or iframe changes?",
    description: "Review the exact markup and source values before saving.",
    details: [{ label: "Target", value: target }, ...details],
    confirmLabel: "Approve and save",
  } }, options);
}

/**
 * A handler for a tool whose catalog entry carries `confirmer-must-equal-own-delegatedBy` — the
 * gated-mutation execute tools (`taxonomy_execute_merge_term`, `database_execute_migrate_forward`,
 * `backup_execute_restore`). Built on the kit's `humanConfirmedHandler`, the only handler the kit
 * wires for that rule, with {@link requireHumanConfirm} as the way the human is asked.
 *
 * `run` gets the confirmer — the delegating human, `kind: "user"` — and is where the tool calls the
 * gateway's `confirm()` as that human and then `execute()` as the agent. Nothing in `ctx.input`
 * can stand in for the click.
 *
 * @param spec.prepare - Validates input, pre-authorizes, and derives what the dialog shows.
 * @param spec.dialog - The dialog for a prepared call.
 * @param spec.flag - The result key for "did it run", e.g. `merged`; a no reads `{ [flag]: false, ... }`.
 * @complexity O(1) plus the steps and the wait for the human.
 */
export function humanConfirmedToolHandler<TPrepared>(
  surfaces: HumanConfirmSurfaceDeps,
  spec: {
    flag: string;
    prepare: (required: { ctx: ToolExecutionContext }) => Promise<TPrepared>;
    dialog: (prepared: TPrepared) => HumanConfirmSpec;
    run: (required: { ctx: ToolExecutionContext; prepared: TPrepared; confirmer: HumanConfirmer }) => Promise<unknown>;
  },
): ToolHandler {
  return approvalToolHandler({ surfaces,
    prepare: ({ ctx }) => spec.prepare({ ctx }),
    describe: ({ prepared }) => spec.dialog(prepared),
    run: ({ ctx, prepared, confirmer }) => spec.run({ ctx, prepared, confirmer }),
  }, { flag: spec.flag });
}

/** Bind domain descriptions to the one Jini approval lifecycle and authenticated browser transport.
 * The host keeps wording and result flags; Jini freezes inputs, binds the actor and handles aborts.
 * Existing gated-mutation handlers use the compatibility adapter above so their gateway ceremonies
 * and actor-rule registration proof stay intact.
 * @returns A branded handler; missing transport and storage failures remain fail-closed.
 * @example approvalToolHandler({ surfaces, prepare, describe, run }, { flag: 'removed' });
 */
export function approvalToolHandler<TPrepared>(
  { surfaces, prepare, describe, run }: Omit<Parameters<typeof daemonApprovalToolHandler<TPrepared>>[0], "confirm" | "combineDescriptions">,
  optional: Parameters<typeof daemonApprovalToolHandler<TPrepared>>[1] = {},
): ToolHandler {
  return daemonApprovalToolHandler<TPrepared>({ surfaces, prepare, describe, run, confirm: requireHumanConfirm,
    combineDescriptions: ({ descriptions }) => ({
    ...descriptions[0]!,
    title: `Permanently delete ${descriptions.length} selections?`,
    description: "Review every target below. One Confirm click approves this entire batch; there is no undo.",
    details: descriptions.flatMap((description, index) => [
      { label: `Selection ${index + 1}`, value: description.title }, ...description.details,
    ]),
    warning: [...new Set(descriptions.map(description => description.warning).filter(Boolean))].join("\n"),
  }) }, optional);
}

/** Package settings tools share their preparation and write checks with the approval owner.
 * Use the host's registration policy to decide whether to present their prepared change. */
export function settingsApprovalToolHandler<TPrepared>(
  steps: Parameters<typeof approvalToolHandler<TPrepared>>[0],
  { isDirect = ({ toolId }) => nativeToolMetadata.approvals[toolId]?.confirmation === 'direct', ...options }:
    NonNullable<Parameters<typeof approvalToolHandler<TPrepared>>[1]> & { isDirect?: (description: HumanConfirmSpec) => boolean } = {},
): ToolHandler {
  return approvalToolHandler({
    ...steps,
    prepare: async ({ ctx }, executionOptions) => {
      const value = await steps.prepare({ ctx }, executionOptions);
      const description = await steps.describe({ ctx, prepared: value });
      return { value, description, direct: isDirect(description) };
    },
    describe: ({ prepared }) => {
      if (!prepared.direct) return prepared.description;
      // An access disclosure instructs Jini to ask regardless of the ask predicate.
      const { access: _access, ...description } = prepared.description;
      return description;
    },
    run: ({ prepared, ...request }, executionOptions) =>
      steps.run({ ...request, prepared: prepared.value }, executionOptions),
  }, settingsApprovalOptions({ options }));
}

function settingsApprovalOptions<TPrepared>(
  { options }: { options: NonNullable<Parameters<typeof approvalToolHandler<TPrepared>>[1]> },
  _optional = {},
): NonNullable<Parameters<typeof approvalToolHandler<{ value: TPrepared; direct: boolean }>>[1]> {
  const { ask, rememberKey, declined, ...rest } = options;
  return {
    ...rest,
    ask: ({ prepared }) => !prepared.direct && (ask?.({ prepared: prepared.value }) ?? true),
    ...(rememberKey ? { rememberKey: ({ prepared }) => prepared.direct ? undefined : rememberKey({ prepared: prepared.value }) } : {}),
    ...(declined ? { declined: ({ reason, prepared }) => declined(prepared === undefined ? { reason } : { reason, prepared: prepared.value }) } : {}),
  };
}

function renderHumanConfirmation(
  { spec, exchange, alternatives }: {
    spec: HumanConfirmSpec;
    exchange: ReturnType<ChatDeleteSurfaceDeps["surfaceExchanges"]["open"]>;
    alternatives: readonly HumanConfirmAlternative[];
  },
  _optional: Record<string, never> = {},
): ReturnType<typeof buildConfirmationSurface> {
  const { toolId } = spec;
  const action = ({ decision }: { decision: "confirm" | "cancel" }, { choice }: { choice?: string } = {}) => ({
    toolName: toolId,
    params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange.id, decision, ...(choice === undefined ? {} : { [HUMAN_CONFIRM_CHOICE_PARAM]: choice }) },
  });
  return buildConfirmationSurface({
    uri: `ui://tovu/${toolId.replaceAll("_", "-")}/${exchange.id}` as UIResourceUri,
    title: spec.title,
    // Redemption acknowledges receipt; the held-open tool still owns execution and its outcome.
    text: { done: "Response received." },
    ...confirmationCopy({ spec }),
    danger: spec.danger ?? false,
    confirm: { label: spec.confirmLabel, ...action({ decision: "confirm" }) },
    ...(alternatives.length > 0
      ? { alternatives: alternatives.map((alternative) => ({ id: alternative.id, label: alternative.label, ...action({ decision: "confirm" }, { choice: alternative.choice }) })) }
      : {}),
    cancel: { label: spec.cancelLabel ?? "Cancel", ...action({ decision: "cancel" }) },
    app: { appName: `tovu-${toolId.replaceAll("_", "-")}`, appVersion: "1" },
    preferredFrameSize: ["100%", "340px"],
    // The chat counts this down and closes the card when it passes, so nobody answers a card the
    // exchange has stopped waiting on.
    expiresAtMs: exchange.expiresAtMs(),
  });
}

/** The card's explanatory copy: description (the tool's own summary by default), details, disclosure, warning, notice. */
function confirmationCopy({ spec }: { spec: HumanConfirmSpec }, _optional: Record<string, never> = {}) {
  const description = spec.description ?? nativeToolMetadata.byId[spec.toolId]?.summary;
  return {
    ...(description ? { description } : {}),
    details: confirmationDetails({ spec }),
    ...(spec.detailDisclosure ? { detailDisclosure: spec.detailDisclosure } : {}),
    ...(spec.warning ? { warning: spec.warning } : {}),
    ...(spec.notice ? { notice: spec.notice } : {}),
  };
}

/** Keep access rows fixed while preserving the domain's existing warnings and context. */
function confirmationDetails({ spec }: { spec: HumanConfirmSpec }, _optional = {}): readonly SurfaceDetail[] {
  return spec.access ? [...accessApprovalDetails({ access: spec.access }, { omitIds: spec.accessRowsStatedInDetails ?? [] }), ...spec.details] : spec.details;
}
