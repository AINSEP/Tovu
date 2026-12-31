/** Tovu's private retained-state RPC. The site owns acceptance and provider configuration;
 * this protocol exposes neither acceptance/recovery writes nor general secret reads. */
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { z } from "zod/v3";
import { ASSISTANT_LIVE_CHATS_NAMESPACE } from "@tovu/contracts/assistant-live-chat-policy";
import { ASSISTANT_CLI_CAPABILITIES } from "@tovu/contracts/assistant-subagents-policy";
import type { DurableRunStore, DurableRunHead } from "@jini-ai/chat/server/durable-runs";
import { TOOL_ATTEMPT_PHASES } from "@jini-ai/daemon/tool-audit";
import { createDaemonCoreRequestSchema } from "@jini-ai/daemon/core-rpc-schema";

/** Only fields the daemon's start/liveness gates read; the daemon already owns its event log.
 * Read afresh at every gate. This is neither a cached acceptance nor a second attempt ledger. */
export type DaemonAttemptHead = Pick<DurableRunHead, "runId" | "workspaceId" | "principalId" | "messageId" | "conversationId" | "cancelReason" | "request">
  & { readonly message: Pick<DurableRunHead["message"], "runStatus"> };
export interface DaemonDurableRunStore extends Pick<DurableRunStore, "captureSession" | "clearSession" | "guardTool" | "completeTool"> {
  find(required: { runId: string; principalId?: string }, optional: Record<string, never>): Promise<DaemonAttemptHead | null>;
}

const id = z.string().min(1).max(1024);
/** `enabled` plus every CLI capability key: the complete set a run may allow. */
const cliConsentKeys = ["enabled", ...ASSISTANT_CLI_CAPABILITIES.map(capability => capability.key)];
export const DAEMON_SETTINGS_NAMESPACES = ["core.instructions", "core.interface", "core.assistant-full-cli", ASSISTANT_LIVE_CHATS_NAMESPACE] as const;
export type DaemonSettingsNamespace = (typeof DAEMON_SETTINGS_NAMESPACES)[number];
export const daemonCoreRequest = createDaemonCoreRequestSchema({ cliConsentKeys, settingsNamespaces: DAEMON_SETTINGS_NAMESPACES });
export const daemonCliKeysRequest = z.object({ operation: z.literal("cliKeys"), input: z.object({ runId: id, agentId: id }).strict() }).strict();
export type DaemonCliKeysRequest = z.infer<typeof daemonCliKeysRequest>;
/** Tovu-only read of the how-tovu-works playbook. The daemon has no plugin lifecycle, so the site
 * resolves it with activation and trust. Jini's request schema has no slot for host operations. */
export const daemonPlaybookRequest = z.object({ operation: z.literal("playbook"), input: z.object({}).strict() }).strict();
export type DaemonPlaybookRequest = z.infer<typeof daemonPlaybookRequest>;

// Only the daemon's retained operations cross this boundary. Store selection stays with the site.
const sessionKey = z.object({ conversationId: id, agentId: id });
const approvalIdentity = z.object({ principalId: id, connectionId: id, toolName: id, fingerprint: id });
const approvalKey = approvalIdentity.extend({ conversationId: id }).strict();
export const daemonStoreRequest = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("sessionGet"), input: sessionKey.strict() }).strict(),
  z.object({ operation: z.literal("sessionSet"), input: sessionKey.extend({ sessionId: id }).strict() }).strict(),
  z.object({ operation: z.literal("sessionClear"), input: sessionKey.strict() }).strict(),
  z.object({ operation: z.literal("approvalHas"), input: approvalKey }).strict(),
  z.object({ operation: z.literal("approvalHasIdentity"), input: approvalIdentity.strict() }).strict(),
  z.object({ operation: z.literal("approvalGrant"), input: z.object({ key: approvalKey, grantedAt: id }).strict() }).strict(),
  z.object({ operation: z.literal("auditAppend"), input: z.object({
    attemptId: id, executionId: id.nullable(), workspaceId: id, runId: id, toolId: id, principalId: id, at: id,
    phase: z.enum(TOOL_ATTEMPT_PHASES),
    detail: z.string().nullable().optional(),
  }).strict() }).strict(),
]);
export type DaemonStoreRequest = z.infer<typeof daemonStoreRequest>;

// The site resolves the tenant and conversation from a previously accepted attempt.
export const daemonPeerRequest = z.object({
  operation: z.literal("peerMessage"),
  input: z.object({ runId: id, uuid: id, sender: z.string().min(1).max(128), text: z.string().min(1),
    reply: z.string().optional() }).strict(),
}).strict();
export type DaemonPeerRequest = z.infer<typeof daemonPeerRequest>;

export const daemonCoreSnapshot = z.object({
  workspaceId: id, ownerPrincipalId: id,
  siteBinding: z.object({ dir: id, name: id }),
  siteStoragePaths: z.object({ contentDbPath: id, mediaUploadsDir: id, chatAttachmentsDir: id }),
  spanEnabled: z.boolean().optional(), traceEnabled: z.boolean(), traceCapture: z.enum(["off", "metadata", "full"]),
});
export type DaemonCoreSnapshot = z.infer<typeof daemonCoreSnapshot>;

/** A refused/unavailable retained-state boundary; never contains a credential or owner payload. */
export class DaemonCoreError extends Error {
  readonly code = "DAEMON_CORE_UNAVAILABLE";
  constructor({ reason }: { reason: string }, _options: Record<string, never> = {}) {
    super(reason); this.name = "DaemonCoreError";
  }
}

// Only committed daemon lifecycle facts cross this boundary. Fixed shapes bound both
// attribute count and key size, and keep raw event payloads out of the telemetry queue.
const coordinate = z.string().min(1).max(256).regex(/^[\w.:/@+-]+$/)
  .refine(text => redactSecretShapes({ text }).text === text);
const point = {
  traceId: coordinate, startedAt: z.number().int().nonnegative().safe(), durationMs: z.literal(0),
};
const approval = {
  ...point, kind: z.literal("approval"), failed: z.literal(false),
  attributes: z.object({
    "approval.id": coordinate, "tool.id": coordinate, "tool.execution_id": coordinate,
    "tool.use_id": coordinate.optional(), "approval.responded_by": z.enum(["human", "agent"]).optional(),
  }).strict(),
};
export const daemonSpanRequest = z.object({
  operation: z.literal("telemetrySpan"),
  input: z.discriminatedUnion("name", [
    z.object({ ...approval, name: z.literal("approval.policy"), outcome: z.enum(["required", "scheduled"]) }).strict(),
    z.object({ ...approval, name: z.literal("approval.card"), outcome: z.enum(["emitted", "handed-off"]) }).strict(),
    z.object({ ...approval, name: z.literal("approval.decision"), outcome: z.enum(["approved", "declined", "expired", "abandoned"]) }).strict(),
    z.object({ ...point, kind: z.literal("run"), name: z.literal("run.stop-requested"), outcome: z.literal("accepted"), failed: z.literal(false) }).strict(),
    z.object({ ...point, kind: z.literal("run"), name: z.literal("process.exit"), outcome: z.enum(["succeeded", "failed", "cancelled"]),
      failed: z.boolean(), attributes: z.object({
        "process.exit_code": z.number().int().safe().optional(), "process.exit_signal": z.string().max(32).regex(/^SIG[A-Z0-9]+$/).optional(),
        "run.work_saved": z.literal(1).optional(),
      }).strict(),
    }).strict(),
  ]),
}).strict();
