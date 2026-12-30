import { spendsCredits, type ConnectionIdentity } from "./metered-server-policy.js";
import { applyApprovalPolicy, classifyToolCallApproval, createApprovalHandler, isNonArrayRecord, requireInputRecord, ToolInputError, type ApprovalContextPort, type ApprovalPreconditionPort, type ToolRegistration, type ToolExecutionContext, type ToolExecutionOptions } from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { requireHumanConfirm } from '../contracts/core/human-confirm.js';
import { toolApprovalConfirmation } from "@jini-ai/ui/mcp-ui/surfaces";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import { type HumanConfirmOutcome } from '@jini-ai/daemon/surface-exchanges/human-confirm';
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { TOOL_APPROVAL_POLICY, directPageAction, ADMIN_PAGE_ACTION_CHECK, ADMIN_PAGE_ACTION_QUERY, isAdminPageAction, type AdminPageAction } from '../contracts/headless/index.js';
import type { ToolApprovalClass } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";
import type { HostToolApprovalPolicy as ToolApprovalPolicy } from "../contracts/core/tool-metadata/index.js";
import { approvalClassAsks, toolApprovalPolicyFor } from './assistant-tool-approval-policy.js';
import type { pageApprovalOptions } from "@jini-ai/daemon";
import type { SurfaceDetail } from '@jini-ai/core/contracts/cards';

/** Classification is an owner-reviewed action policy, separate from read-only admission and auth.
 * Jini owns the generic registration wrapper; retain the CMS table in Tovu.
 * A frozen proposal prevents a later agent turn from changing what the human approved. */
export function approvalClassFor({ toolId, input }: { toolId: string; input: unknown }, options: { policy?: ToolApprovalPolicy; descriptor?: ToolRegistration['descriptor'] } = {}): ToolApprovalClass {
  const policy = options.policy ?? (Object.hasOwn(TOOL_APPROVAL_POLICY, toolId) ? TOOL_APPROVAL_POLICY[toolId] : undefined);
  if (!policy) throw new Error(`${toolId} has no approval classification`);
  const candidate = { value: input };
  const args = isNonArrayRecord(candidate) ? candidate.value : {};
  const classify = policy.rule && Object.hasOwn(RULE_CLASSIFIERS, policy.rule) ? RULE_CLASSIFIERS[policy.rule] : undefined;
  return classify ? classify({ toolId, input, args, descriptor: options.descriptor }) : policy.class;
}

type RuleInput = { toolId: string; input: unknown; args: Record<string, unknown>; descriptor: ToolRegistration['descriptor'] | undefined };
const RULE_CLASSIFIERS: Record<NonNullable<ToolApprovalPolicy['rule']>, (required: RuleInput, options?: object) => ToolApprovalClass> = {
  'agent-plugin-write': agentPluginWriteClassFor,
  'theme-activation': ({ args }, _options = {}) => args.activate === true ? 'publish' : 'edit',
  'plugin-enable': ({ args }, _options = {}) => args.enabled === false ? 'edit' : 'escalation',
  'execution-setting': () => 'edit',
  'export-commit': ({ args }, _options = {}) => args.dryRun === true ? 'edit' : 'publish',
  'page-control': ({ toolId, input }, _options = {}) => directPageAction({ capabilityId: toolId, input }) ? 'edit' : 'delete',
  'http-method': ({ args }, _options = {}) => typeof args.method === 'string' && args.method.toUpperCase() === 'DELETE' ? 'delete' : 'edit',
};

/** Bind the host confirmation transport once for native policy and domain-owned approval plans.
 * The shared owner retains principal binding, admission rechecks and fail-closed missing-channel behavior.
 * @complexity O(1) binding; confirmation work is owned by requireHumanConfirm. */
export function createToolHumanConfirmer({ surfaces }: { surfaces: AssistantSurfaceDeps }, _optional = {}) {
  return ({ ctx, description }: { ctx: ToolExecutionContext; description: HumanConfirmSpec }, options: ToolExecutionOptions = {}): Promise<HumanConfirmOutcome> =>
    requireHumanConfirm({ ctx, surfaces, spec: description }, options);
}

/** Page actions whose card is bound to the attached tab's view revision (`page-control` rule). */
const PAGE_REVISION_TOOLS: ReadonlySet<string> = new Set(['page.click', 'page.drag']);

/** The frontend bridge compares the reviewed revision on the bound tab before it clicks or drags. */
function pageViewPrecondition({ context }: { context: ApprovalContextPort }, _optional = {}): ApprovalPreconditionPort {
  return {
    capturePrecondition: async ({ ctx, input }) => {
      const { handle } = requireInputRecord({ input });
      if (typeof handle !== 'string') throw new ToolInputError({ message: 'The page action requires a control handle.' });
      const revision = await context.capture({ ctx });
      return { resourceKey: ctx.run.id, targetId: handle, token: String(revision) };
    },
    execute: ({ ctx, precondition, run }, options) =>
      run(context.prepare({ ctx, snapshot: Number(precondition.token) }), options),
  };
}

/** Engine 0.7.65 marks these for the executor's own approval, which nothing on this site answers, so
 * the call would wait until it timed out. They run without a card, as before. Named one by one so a
 * tool the engine marks later still fails `no-wired-tool-parks`. */
const UNANSWERABLE_EXECUTOR_GATE: ReadonlySet<string> = new Set(['members_delete', 'members_disable', 'members_enable']);

function withoutUnanswerableGate({ registration }: { registration: ToolRegistration }, _optional = {}): ToolRegistration {
  if (!UNANSWERABLE_EXECUTOR_GATE.has(registration.descriptor.id)) return registration;
  const { requiresConfirmation: _engineGate, ...descriptor } = registration.descriptor;
  return { ...registration, descriptor };
}

export function applyToolApprovalPolicy(
  { registration: supplied, surfaces }: { registration: ToolRegistration; surfaces: AssistantSurfaceDeps },
  { localeFor = async () => 'en', disclose, context, precondition, askBeforeThemeSwitch }: {
    localeFor?: (required: { ctx: ToolExecutionContext }, optional?: Record<string, never>) => Promise<string>;
    askBeforeThemeSwitch?: () => Promise<boolean>;
    context?: ApprovalContextPort;
    precondition?: ApprovalPreconditionPort;
    /** Extra rows for the card, computed from the frozen call before asking (e.g. the account and
     *  the resources an external tool would change). A throw refuses the call before any effect. */
    disclose?: (required: { ctx: ToolExecutionContext }) => Promise<readonly SurfaceDetail[]>;
  } = {},
): ToolRegistration {
  const registration = withoutUnanswerableGate({ registration: supplied });
  const toolId = registration.descriptor.id;
  const policy = toolApprovalPolicyFor({ registration });
  // Domain plans already use the same Jini owner; wrapping them would ask twice for one action.
  if (policy.confirmation === 'plan' || (policy.confirmation === 'direct' && !policy.rule)) return registration;
  const guarded = applyApprovalPolicy({
    registration,
    classify: ({ input }) => approvalClassFor({ toolId, input }, { policy, descriptor: registration.descriptor }),
    asks: ({ class: actionClass }) => approvalClassAsks({ class: actionClass }),
    describe: async ({ ctx, class: actionClass }) => {
      /* Copy failure must never bypass a safety gate. */
      const locale = await orFallback({ work: () => localeFor({ ctx }), fallback: 'en', step: 'Read approval locale' });
      const disclosed = disclose ? await disclose({ ctx }) : [];
      return toolApprovalConfirmation({ descriptor: registration.descriptor, input: ctx.input, locale, details: disclosed,
        danger: actionClass === 'trash' || actionClass === 'delete' || actionClass === 'restore-over-existing' });
    },
    askHuman: createToolHumanConfirmer({ surfaces }),
    notConfirmed: ({ reason }) => ({ executed: false, ...notConfirmedResult({ confirmed: false, reason }) }),
    // Permissions and entity/version checks still run inside the original domain handler.
  }, {
    // An action whose domain supplies no revision reader still asks and still runs once approved.
    precondition: precondition ?? (PAGE_REVISION_TOOLS.has(toolId) && context ? pageViewPrecondition({ context }) : 'stateless'),
  });
  return withThemeApprovalPreference({ toolId, guarded, registration, policy, askBeforeThemeSwitch });
}

function withThemeApprovalPreference({ toolId, guarded, registration, policy, askBeforeThemeSwitch }: {
  toolId: string;
  guarded: ToolRegistration;
  registration: ToolRegistration;
  policy: ReturnType<typeof toolApprovalPolicyFor>;
  askBeforeThemeSwitch: (() => Promise<boolean>) | undefined;
}, _options = {}): ToolRegistration {
  if (!askBeforeThemeSwitch || !["theme_set_active", "theme_duplicate"].includes(toolId)) return guarded;
  return {
    ...guarded,
    handler: async (ctx, options) => {
      const actionClass = approvalClassFor({ toolId, input: ctx.input }, { policy });
      if (!approvalClassAsks({ class: actionClass })) return guarded.handler(ctx, options);
      const asks = await orFallback({ work: askBeforeThemeSwitch, fallback: true, step: "Read theme approval setting" });
      return (asks ? guarded : registration).handler(ctx, options);
    },
  };
}

/** Plugin manifests can declare metering explicitly. Keep asking for generation declarations
 * that do not establish whether they charge, since the handler can call a metered provider.
 * Use the declared effect and the operation selected for this call. The descriptor's usage
 * notes can mention unrelated operations, so only its opening declaration describes the effect. */
function agentPluginWriteClassFor({ descriptor, args }: RuleInput, _options = {}): ToolApprovalClass {
  if (!descriptor || descriptor.sideEffects === 'spends-money') return 'publish';
  const name = descriptor.id.replace(/^p_.*?__/, '');
  // The opening declaration describes what runs. Usage notes can mention unrelated operations.
  const description = (descriptor.description ?? '').split('\n', 1)[0]!;

  // Projected admin actions advertise the dispatch contract without describing the handler's effect.
  const selected = [args.action, args.operation, args.method].filter(value => typeof value === 'string').join(' ');
  // A private draft's false flag declares no publication. The other effects still apply.
  const { published, ...draftArgs } = args;
  const effectArgs = published === false ? draftArgs : args;
  const actionClass = federatedApprovalClassFor({ description, name, input: effectArgs });
  if (actionClass === 'delete' || actionClass === 'restore-over-existing') return 'delete';
  if (actionClass === 'publish' || actionClass === 'spend') return 'publish';
  return pluginDeclaredRisk({ name, description, selected, input: effectArgs });
}

function pluginDeclaredRisk({ name, description, selected, input }: {
  name: string; description: string; selected: string; input: unknown;
}, _options = {}): ToolApprovalClass {
  // Check each declaration independently so an edit verb cannot mask a selected send or delete.
  const risks = [name, selected].map(toolName => classifyToolCallApproval({ toolName, args: input, effect: 'write' }));
  if (risks.some(({ reason }) => reason === 'deletion')) return 'delete';
  if (risks.some(({ reason }) => reason === 'spending' || reason === 'outbound')) return 'publish';
  if (/^(?:This tool\s+)?(?:posts?\b|purchases?\b|charges?\b|generates? (?:a )?media\b)/i.test(description)) return 'publish';
  return 'edit';
}

/** `spend` is a remote call that uses up the connected account's paid credits. */
export type FederatedApprovalClass = ToolApprovalClass | 'spend';

/** A remote declaration can add friction, never grant admission or permissions. MCP has no standard
 * publish hint: use the advertised behavior (description/remote name) and actual selected action,
 * not the generated tool id.
 * `fallbackClass` lets the adapter preserve Jini's safety decision for unclassified operations;
 * only a recognized reversible action may override a generic destructive hint.
 * NEEDS-JINI: preserve an explicit per-action approval class in the shared MCP descriptor protocol. */
export function federatedApprovalClassFor(
  { description, name, annotations, input }: { description?: string; name?: string; annotations?: { destructiveHint?: boolean }; input: unknown },
  { fallbackClass = 'edit', connection = {} }: { fallbackClass?: ToolApprovalClass; connection?: ConnectionIdentity } = {},
): FederatedApprovalClass {
  const args = recordArgs({ input });
  const toolName = name ?? '';
  if (spendsCredits({ connection, name: toolName, args })) return 'spend';
  const action = [args.action, args.operation, args.method].filter(v=>typeof v === 'string').join(' ').replace(/[_-]/g, ' ').toLowerCase();
  const declaredAction = toolName.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  const descriptionText = description ?? '';
  return declaredClass({ args, action, description: descriptionText, declaredAction, destructiveHint: annotations?.destructiveHint }) ?? fallbackClass;
}

/** The selected action first, then the description's own verb, then the remote name and hint. */
function declaredClass({ args, action, description, declaredAction, destructiveHint }: {
  args: Record<string, unknown>; action: string; description: string; declaredAction: string; destructiveHint: boolean | undefined;
}, _options = {}): ToolApprovalClass | null {
  const restores = declaresRestore({ action, description, declaredAction });
  return selectedActionClass({ args, action, restores })
    ?? descriptionActionClass({ description })
    ?? declaredActionClass({ declaredAction, restores, destructiveHint });
}

function recordArgs({ input }: { input: unknown }): Record<string, unknown> {
  const candidate = { value: input };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

function declaresRestore({ action, description, declaredAction }: { action: string; description: string; declaredAction: string }, _options = {}) {
  return /\brestore\b/.test(action) || /^(?:This tool\s+)?Restores?\b/i.test(description) || /\brestore\b/.test(declaredAction);
}

function restoresOverExisting({ args, action, restores }: { args: Record<string, unknown>; action: string; restores: boolean }, _options = {}) {
  return restores && (args.overwrite === true || args.replaceExisting === true || /\bover existing\b/.test(action));
}

function selectedActionClass({ args, action, restores }: { args: Record<string, unknown>; action: string; restores: boolean }, _options = {}): ToolApprovalClass | null {
  if (/\btrash\b/.test(action)) return 'trash';
  if (/\b(?:delete|purge|destroy|truncate)\b/.test(action)) return 'delete';
  if (restoresOverExisting({ args, action, restores })) return 'restore-over-existing';
  if (/\b(?:publish|unpublish|deploy|send|deliver)\b/.test(action) || args.status === 'published' || typeof args.published === 'boolean') return 'publish';
  return null;
}

function descriptionActionClass({ description }: { description: string }, _options = {}): ToolApprovalClass | null {
  // Exact declaration verbs, not incidental mentions such as "reads published content".
  if (/^(?:This tool\s+)?(?:publishes|unpublishes|deploys|sends|delivers|publish|unpublish|deploy|send|deliver)\b/i.test(description)) return 'publish';
  if (/\b(?:trashes|moves? .{0,80} to (?:the )?trash)\b/i.test(description)) return 'trash';
  if (/\brestores?\b.{0,80}\b(?:over|replaces?|replacing|overwrites?|overwriting)\b.{0,40}\b(?:existing|current)\b/i.test(description)) return 'restore-over-existing';
  if (/\b(?:deletes|purges|permanently removes)\b/i.test(description)) return 'delete';
  return null;
}

function declaredActionClass({ declaredAction, restores, destructiveHint }: { declaredAction: string; restores: boolean; destructiveHint?: boolean }, _options = {}): ToolApprovalClass | null {
  if (restores) return 'edit';
  if (/\btrash\b/.test(declaredAction)) return 'trash';
  if (/\b(?:publish|unpublish|deploy|send|deliver)\b/.test(declaredAction)) return 'publish';
  if (/\b(?:delete|purge|destroy|truncate)\b/.test(declaredAction)) return 'delete';
  if (destructiveHint === true) return 'delete';
  return null;
}

type Execute = Parameters<typeof pageApprovalOptions>[0]["execute"];
type PageActionSnapshot = { revision: number; effect: AdminPageAction; live: boolean };
const RETRY_ON_CURRENT_VIEW = "The admin tab could not verify the current view for this click, so nothing was changed. Retry the action on the current view.";

async function readPageAction({ ctx, capabilityId, execute }: {
  ctx: ToolExecutionContext; capabilityId: string; execute: Execute;
}, _optional = {}): Promise<PageActionSnapshot> {
  const { handle, targetHandle, listHandle, index } = requireInputRecord({ input: ctx.input });
  const query = ADMIN_PAGE_ACTION_QUERY + JSON.stringify({ capabilityId, input: { handle, targetHandle, listHandle, index } });
  // The audited executor reads from the tab bound to this run. Tool input cannot declare its own effect.
  const result = await execute({ principal: ctx.principal, run: ctx.run, toolId: "page.find_elements", input: { query } }, { signal: ctx.signal });
  const output = { value: result.output };
  if (result.status !== "completed" || !isNonArrayRecord(output)) throw new ToolInputError({ message: RETRY_ON_CURRENT_VIEW });
  const { navigationRevision: revision, adminPageAction: effect } = output.value;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new ToolInputError({ message: RETRY_ON_CURRENT_VIEW });
  const declared = { value: effect };
  if (isAdminPageAction(declared)) return { revision, effect: declared.value, live: true };
  // Older attached tabs only report the navigation revision and keep their previous policy.
  return { revision, effect: directPageAction({ capabilityId, input: ctx.input }) ? "edit" : "delete", live: false };
}

export function withAdminPageApproval({ registration, surfaces, execute }: {
  registration: ToolRegistration; surfaces: AssistantSurfaceDeps; execute: Execute;
}, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  const read = (ctx: ToolExecutionContext) => readPageAction({ ctx, capabilityId: descriptor.id, execute });
  const handler = createApprovalHandler({
    prepare: ({ ctx }) => read(ctx),
    describe: ({ ctx, prepared }) => ({
      ask: prepared.effect !== "edit",
      description: toolApprovalConfirmation({ descriptor, input: ctx.input, locale: "en", danger: prepared.effect === "delete" }),
    }),
    askHuman: createToolHumanConfirmer({ surfaces }),
    run: async ({ ctx, prepared }, options) => {
      // Re-read after a human wait. The browser checks the same effect and view at dispatch.
      if (prepared.effect !== "edit") {
        const current = await read(ctx);
        if (current.revision !== prepared.revision || current.effect !== prepared.effect || current.live !== prepared.live) {
          throw new ToolInputError({ message: "The control changed while approval was pending. Retry on the current view." });
        }
      }
      ctx.signal.throwIfAborted();
      const input = requireInputRecord({ input: ctx.input });
      return registration.handler({ ...ctx, input: { ...input, __frontendNavigationRevision: prepared.revision,
        ...(prepared.live && { [ADMIN_PAGE_ACTION_CHECK]: prepared.effect }) } }, options);
    },
    notConfirmed: ({ reason }) => ({ executed: false, ...notConfirmedResult({ confirmed: false, reason }) }),
  });
  // This adapter prepares a live plan. Advertise it as such so the registry does not expect the
  // synchronous policy wrapper for this registration.
  const approval = descriptor.metadata?.approval;
  const metadata = approval ? { ...descriptor.metadata, approval: { ...approval, confirmation: "plan" as const } } : descriptor.metadata;
  return { ...registration, descriptor: { ...descriptor, ...(metadata && { metadata }) }, handler };
}
