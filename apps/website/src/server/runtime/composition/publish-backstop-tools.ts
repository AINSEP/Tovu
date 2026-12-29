import {
  buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext,
} from "@jini-ai/core";
import {
  backstopRunRoute, backstopSendRoute, backstopStatusRoute, backstopUndoRoute,
  type BackstopCheckedRequest, type BackstopReadRouteDeps, type BackstopSendRouteDeps,
} from "@jini-ai/cms/admin-http/routes/publish-content/backstop";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { publishBackstopMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { checkRawValues } from "#src/features/publish-content/backstop-policy";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { backstopReadPorts, backstopSendPorts, backstopUndoPorts, type BackstopRoutePorts } from "./modules/publish-content-backstop.js";

const DOMAIN = "publish-backstop";
const PERMISSION = "publish.backstop";
const STATUS = "publish_backstop_status";
const RUN = "publish_backstop_get_run";
const PLAN = "publish_backstop_plan";
const SEND = "publish_backstop_send";
const UNDO = "publish_backstop_undo";
const text = { type: "string" } as const;
const texts = { type: "array", items: text } as const;
const object = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "object", additionalProperties: false, properties, required });

const selection = {
  peerId: text, reason: text, files: texts, overwriteEntityKeys: texts,
  rows: { type: "array", items: object({ table: text, pk: { type: "object" } }, ["table", "pk"]) },
};
const example = { peerId: "peer-id", reason: "Update the footer on the live site", files: ["assets/footer.txt"] };
export const publishBackstopCatalog: readonly AgentToolDefinition[] = [
  { name: STATUS, description: "Check whether you can send items by hand and whether this site has its send history installed.",
    authorization: { permission: PERMISSION }, sideEffects: "none", inputSchema: object({}), inputExample: {} },
  { name: RUN, description: "Read a hand-send recorded on this destination site, including which items it affected and whether you can undo it.",
    authorization: { permission: PERMISSION }, sideEffects: "none", inputSchema: object({ runId: text }, ["runId"]), inputExample: { runId: "run-id" } },
  { name: PLAN, description: "Stage items that regular publishing does not cover, so the destination can check what would change. Use a peer ID from publish_content_list_peers, a reason, and site-relative files or rows with their full primary-key values. Human approval is required because staging sends the selected content to the peer.",
    authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    inputSchema: object(selection, ["peerId", "reason"]), inputExample: example },
  { name: SEND, description: "Finish a manual publish. Use the logId from publish_backstop_plan and repeat its peerId, reason and selection. A person reviews the actual staged items before they go live.",
    authorization: { permission: PERMISSION }, sideEffects: "mutates-durable-state",
    inputSchema: object({ ...selection, logId: text }, ["peerId", "reason", "logId"]), inputExample: { ...example, logId: "log-id" } },
  { name: UNDO, description: "Undo a hand-send on this destination site using the runId from publish_backstop_get_run. A person approves the rollback. Items changed since the send are left alone.",
    authorization: { permission: PERMISSION }, sideEffects: "deletes-durable-state",
    inputSchema: object({ runId: text }, ["runId"]), inputExample: { runId: "run-id" } },
];

const risk: DerivedRiskByToolId = new Map(publishBackstopCatalog.map(definition => [definition.name, definition.sideEffects!]));

function readInput({ ctx, fields }: { ctx: ToolExecutionContext; fields: object }) {
  const input = requireInputRecord({ input: ctx.input ?? {} });
  if (Object.keys(input).some(key => !Object.hasOwn(fields, key))) {
    throw new ToolInputError({ message: "Use only the fields listed for this hand-send action." });
  }
  return input;
}

type Routes = BackstopReadRouteDeps;

type Result<T> = { ok: true; value: T } | { ok: false };

async function routeValue<T>({ work }: { work: () => Result<T> | Promise<Result<T>> }): Promise<T> {
  try {
    const result = await work();
    if (result.ok) return result.value;
    throw new ToolInputError({ message: "The hand-send action could not complete. Check Publishing for details." });
  } catch (error) {
    if (!(error instanceof RouteRefusalError)) throw error;
    const body = error.response.body as { error?: unknown } | null;
    const message = typeof body?.error === "string" ? redactSecretShapes({ text: body.error }).text : "The hand-send action could not complete.";
    throw new ToolInputError({ message }, { cause: error });
  }
}

function status({ reads, ctx }: { reads: Routes; ctx: ToolExecutionContext }) {
  return routeValue({ work: () => backstopStatusRoute.handle({ deps: reads, input: undefined, context: { id: ctx.principal.id } }) });
}

function readRun({ reads, ctx, runId }: { reads: Routes; ctx: ToolExecutionContext; runId: string }) {
  return routeValue({ work: () => backstopRunRoute.handle({ deps: reads, input: { runId }, context: { id: ctx.principal.id } }) });
}

function sendRoute({ ports, ctx, body }: { ports: BackstopSendRouteDeps; ctx: ToolExecutionContext; body: Record<string, unknown> }) {
  return routeValue({ work: () => backstopSendRoute.handle({ deps: ports, input: { body }, context: { id: ctx.principal.id } }) });
}

async function prepareTransfer({ ports, ctx, action }: { ports: BackstopSendRouteDeps; ctx: ToolExecutionContext; action: "plan" | "send" }) {
  const ready = await status({ reads: ports, ctx });
  if (!ready.installed) throw new ToolInputError({ message: "Send by hand needs its audit storage installed." });
  const input = readInput({ ctx, fields: action === "plan" ? selection : { ...selection, logId: text } });
  const peerId = requireString({ input, key: "peerId" });
  const peer = await ports.findPeer({ peerId });
  if (!peer) throw new ToolInputError({ message: "The connected live site was not found. Use publish_content_list_peers." });
  const address = new URL(peer.baseUrl);
  const body = { ...input, peerId, action, typedHost: address.host };
  const checked = ports.checkRequest({ body, destinationHost: address.host });
  if ("error" in checked) throw new ToolInputError({ message: checked.error });
  if (checkRawValues({ values: { selection: JSON.stringify(checked.request.selection) } })) {
    throw new ToolInputError({ message: "An item selector may contain a credential. Choose an item without secret values." });
  }
  return { body, request: checked.request, address };
}

function selectionDetails({ selection: selected }: BackstopCheckedRequest) {
  return [
    ...(selected.files ?? []).map(value => ({ label: "File", value })),
    ...(selected.rows ?? []).map(({ table, pk }) => ({ label: table, value: JSON.stringify(pk) })),
  ];
}

function approvedPeer({ ports, address }: { ports: BackstopSendRouteDeps; address: URL }): BackstopSendRouteDeps {
  return { ...ports, findPeer: async input => {
    const peer = await ports.findPeer(input);
    // Address changes while the card is open require a new confirmation.
    if (peer && new URL(peer.baseUrl).href === address.href) return peer;
    throw new ToolInputError({ message: "The destination changed. Check the destination again before sending." });
  } };
}

function planTool({ ports, surfaces }: { ports: BackstopSendRouteDeps; surfaces: AssistantSurfaceDeps }) {
  return approvalToolHandler({ surfaces,
    prepare: ({ ctx }) => prepareTransfer({ ports, ctx, action: "plan" }),
    describe: ({ prepared }) => ({
      toolId: PLAN, errorCode: "BACKSTOP_PLAN", title: "Send these items for a publishing check?",
      description: "This transfers the selection to the destination for review before it can go live.",
      details: [{ label: "Destination", value: prepared.address.origin }, ...selectionDetails(prepared.request)],
      confirmLabel: "Send for review",
    }),
    run: async ({ ctx, prepared }) => {
      const result = await sendRoute({ ports: approvedPeer({ ports, address: prepared.address }), ctx, body: prepared.body });
      // Plans contain staged content and transport details. Only counts and the audit ID belong in chat.
      return { planned: typeof result.logId === "string", logId: result.logId,
        itemCount: Array.isArray(result.entities) ? result.entities.length : 0,
        skippedCount: Array.isArray(result.skipped) ? result.skipped.length : 0 };
    },
  }, { flag: "planned" });
}

function sendTool({ ports, surfaces }: { ports: BackstopSendRouteDeps; surfaces: AssistantSurfaceDeps }) {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const prepared = await prepareTransfer({ ports, ctx, action: "send" });
      requireString({ input: prepared.body, key: "logId" });
      const checked = await sendRoute({ ctx, body: prepared.body, ports: {
        ...ports,
        // Let the same send route validate the plan before showing the card, without contacting the peer.
        redeemPlan: async ({ log }) => ({ items: log.items, overwrite: log.details.overwriteEntityKeys }),
      } });
      return { ...prepared, items: checked.items as ReadonlyArray<{ entityType: string; id: string }>,
        overwrite: Array.isArray(checked.overwrite) && checked.overwrite.length > 0 };
    },
    describe: ({ prepared }) => ({
      toolId: SEND, errorCode: "BACKSTOP_SEND", title: "Publish these staged items?",
      details: [{ label: "Destination", value: prepared.address.origin }, ...prepared.items.map(({ entityType, id }) =>
        ({ label: entityType, value: redactSecretShapes({ text: id }).text }))],
      ...(prepared.overwrite ? { danger: true, warning: "The staged plan includes overwrites of live content." } : {}),
      confirmLabel: "Publish now",
    }),
    run: async ({ ctx, prepared }) => {
      const result = await sendRoute({ ports: approvedPeer({ ports, address: prepared.address }), ctx, body: prepared.body });
      return { sent: true, runId: result.runId, logId: result.logId };
    },
  }, { flag: "sent" });
}

function undoTool({ reads, deps, surfaces }: { reads: Routes; deps: BackstopRoutePorts; surfaces: AssistantSurfaceDeps }) {
  return approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      await status({ reads, ctx });
      const runId = requireString({ input: readInput({ ctx, fields: { runId: text } }), key: "runId" });
      const summary = await readRun({ reads, ctx, runId });
      if (!summary.canUndo) throw new ToolInputError({ message: "This send has no undo available." });
      return { runId, count: (summary.items as unknown[]).length };
    },
    describe: ({ prepared }) => ({
      toolId: UNDO, errorCode: "BACKSTOP_UNDO", title: "Undo this hand-send?",
      details: [{ label: "Run", value: prepared.runId }, { label: "Items in the send", value: String(prepared.count) }],
      warning: "This can remove items added by the send or replace them with their previous versions.",
      danger: true, confirmLabel: "Undo send",
    }),
    run: async ({ ctx, prepared }) => {
      const result = await routeValue({ work: () => backstopUndoRoute.handle({
        deps: backstopUndoPorts({ deps, reporter: processIncidentReporter }), input: { runId: prepared.runId }, context: { id: ctx.principal.id },
      }) });
      return { reverted: true, restoredCount: result.undone, skippedCount: (result.skipped as unknown[]).length };
    },
  }, { flag: "reverted" });
}

export function buildPublishBackstopRegistrations({ deps, surfaces }: { deps: BackstopRoutePorts; surfaces: AssistantSurfaceDeps }, _optional = {}) {
  const reads = backstopReadPorts({ deps });
  const ports = backstopSendPorts({ deps, reporter: processIncidentReporter });
  return buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/publish-backstop-tools.ts",
    catalog: indexCatalogById({ catalog: publishBackstopCatalog }), derivedRisk: risk, metadata: publishBackstopMetadata,
    handlers: {
      [STATUS]: ctx => {
        readInput({ ctx, fields: {} });
        return status({ reads, ctx });
      },
      [RUN]: async ctx => {
        await status({ reads, ctx });
        const runId = requireString({ input: readInput({ ctx, fields: { runId: text } }), key: "runId" });
        const result = await readRun({ reads, ctx, runId });
        return { ...result, reason: redactSecretShapes({ text: String(result.reason) }).text };
      },
      [PLAN]: planTool({ ports, surfaces }), [SEND]: sendTool({ ports, surfaces }), [UNDO]: undoTool({ reads, deps, surfaces }),
    },
  });
}

export function contributePublishBackstopTools(_required = {}, _optional = {}): ToolContributor<BackstopRoutePorts, AssistantSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildPublishBackstopRegistrations({ deps, surfaces }) };
}
