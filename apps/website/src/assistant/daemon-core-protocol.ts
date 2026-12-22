/** Tovu's private retained-state RPC. The site owns acceptance and provider configuration;
 * this protocol exposes neither acceptance/recovery writes nor a provider settings secret. */
import { z } from "zod/v3";
import { ASSISTANT_CLI_CAPABILITIES } from "@tovu/contracts/assistant-subagents-policy";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import type { DurableRunStore, DurableRunHead } from "@jini-ai/chat/server/durable-runs";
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
export const DAEMON_SETTINGS_NAMESPACES = ["core.instructions", "core.interface", "core.assistant-full-cli"] as const;
export type DaemonSettingsNamespace = (typeof DAEMON_SETTINGS_NAMESPACES)[number];
export const daemonCoreRequest = createDaemonCoreRequestSchema({ cliConsentKeys, settingsNamespaces: DAEMON_SETTINGS_NAMESPACES });
/** Tovu-only read of the how-tovu-works playbook. The daemon has no plugin lifecycle, so the site
 * resolves it with activation and trust. Jini's request schema has no slot for host operations. */
export const daemonPlaybookRequest = z.object({ operation: z.literal("playbook"), input: z.object({}).strict() }).strict();
export type DaemonPlaybookRequest = z.infer<typeof daemonPlaybookRequest>;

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
  traceEnabled: z.boolean(), traceCapture: z.enum(["off", "metadata", "full"]),
});
export type DaemonCoreSnapshot = z.infer<typeof daemonCoreSnapshot>;

/** A refused/unavailable retained-state boundary; never contains a credential or owner payload. */
export class DaemonCoreError extends Error {
  readonly code = "DAEMON_CORE_UNAVAILABLE";
  constructor({ reason }: { reason: string }, _options: Record<string, never> = {}) {
    super(reason); this.name = "DaemonCoreError";
  }
}

const refusalBody = z.object({
  error: z.union([z.string(), z.object({ code: z.string().optional(), message: z.string().optional() })]).optional(),
  code: z.string().optional(), message: z.string().optional(), requestId: z.string().optional(),
});

/** What the other process said when it refused a loopback call: `(409 RUN_CLOSED: the run ended)`.
 * Reads only the error fields of a JSON body, never the rest of it, and redacts secret shapes; a body
 * that is empty, not JSON or without those fields leaves the status alone. O(body bytes). */
export function refusalDetail({ status, text }: { status: number; text: string }, _options = {}): string {
  const body = parseRefusal(text);
  const nested = typeof body.error === "string" ? { message: body.error } : body.error;
  const head = [status, nested?.code ?? body.code].filter(part => part !== undefined).join(" ");
  const said = [nested?.message ?? body.message, body.requestId].filter(Boolean).join(", ");
  return `(${said ? `${head}: ${redactSecretShapes({ text: said }).text.slice(0, 500)}` : head})`;
}

function parseRefusal(text: string): z.infer<typeof refusalBody> {
  try { return refusalBody.safeParse(JSON.parse(text)).data ?? {}; }
  catch { return {}; } // A proxy or crash page is not JSON; the status is still reported.
}
