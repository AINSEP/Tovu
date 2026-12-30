import type { ToolAccessChange } from '@jini-ai/core/contracts/site/daemon';
import { assistantDaemonToken } from '../../lifecycle/assistant-daemon-connection.js';
import { getAgentDaemonUrl } from '../../lifecycle/agent-daemon-port.js';
import type { DaemonCallOptions } from './assistant-daemon-client.js';

import { ToolAccessLoweringError } from '@jini-ai/core/tool-access-change';
import { readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { redactedFailureText } from '#src/platform/failure-text';

import { httpRefusalReason, readHttpRefusal } from '@tovu/contracts/http-refusal';
import { maskSecretsAndPaths, refusalReason } from '../../../inbound/shared/refusal-reason.js';

type LoweringOptions = DaemonCallOptions & { send?: typeof fetch; daemonUrl?: () => string; token?: () => string | undefined };

/** Resolve cold-safe host ports only when the caller did not supply them. */
async function loweringPorts(optional: LoweringOptions) {
  const isReady = optional.isReady ?? (await import('../../lifecycle/daemon-supervisor.js')).isAssistantDaemonReady;
  const send = () => optional.send ? Promise.resolve(optional.send) : import('./assistant-daemon-client.js').then(module => module.daemonFetch(optional));
  return { isReady, send, token: optional.token ?? assistantDaemonToken, url: optional.daemonUrl ?? getAgentDaemonUrl };
}

/** A success reply lists run ids, so this is far above the refusal-body bound. */
const MAX_LOWERING_REPLY_BYTES = 1024 * 1024;

/** The one public error, carrying why. Logged here because the roster-change bus replaces a
 * listener's error with its own, so no later handler sees the cause.
 * @complexity O(n) in the message length. */
export function loweringFailure({ cause }: { cause: unknown }, { exactSecrets }: { exactSecrets?: readonly string[] } = {}): ToolAccessLoweringError {
  console.warn('[assistant] tool access was not lowered:', redactedFailureText({ error: cause }, { exactSecrets }));
  return Object.assign(new ToolAccessLoweringError(), { cause });
}

/** Whether the reply certifies the stop. A body that is not JSON does not. */
function confirmsStop({ text }: { text: string }): boolean {
  try { return (JSON.parse(text) as { ok?: unknown } | null)?.ok === true; } catch { return false; }
}

/** The headers still identify the refusal when the response stream fails before yielding JSON. */
async function readLoweringReply({ response, signal, token }: { response: Response; signal: AbortSignal; token: string }, _optional = {}): Promise<string> {
  try {
    const { text } = await readFetchResponseText({ response, signal, maxResponseBytes: MAX_LOWERING_REPLY_BYTES, result: 'details', onLimit: 'truncate' });
    return text;
  } catch (error) {
    throw failedRead({ status: response.status, error, token });
  }
}

function failedRead({ status, error, token }: { status: number; error: unknown; token: string }, _optional = {}): Error {
  const reason = redactedFailureText({ error }, { exactSecrets: [token] }).slice(0, 2048);
  return new Error(`Could not read the tool access response (${status}): ${reason}`, { cause: error });
}

async function loweringRefusal({ response, signal, token }: { response: Response; signal: AbortSignal; token: string }, _optional = {}): Promise<Error> {
  const refusal = await readHttpRefusal({ response }, { exactSecrets: [token], redact: maskSecretsAndPaths, signal })
    .catch((cause: unknown) => ({ status: response.status, problem: 'unreadable' as const, cause }));
  if (refusal.problem === 'unreadable') return failedRead({ status: refusal.status, error: refusal.cause, token });
  const reason = httpRefusalReason(refusal);
  return new Error(`tool access lowering refused (${refusal.status})${reason ? `: ${reason}` : ''}`);
}

/** Await the existing daemon's Stop and cleanup; never launch a cold daemon just to stop nothing.
 * The endpoint and credential are selected by the site server, never supplied by a model.
 * @complexity One authenticated control request at most 1 KiB; bounded by the cleanup deadline.
 */
export async function lowerAssistantToolAccess(required: ToolAccessChange, optional: LoweringOptions = {}): Promise<void> {
  const ports = await loweringPorts(optional);
  if (!ports.isReady()) return;
  const body = JSON.stringify(required);
  if (Buffer.byteLength(body) > 1024) throw loweringFailure({ cause: new Error('the tool access change is larger than 1 KiB') });
  const token = ports.token();
  if (!token) throw loweringFailure({ cause: new Error('no daemon credential is available') });
  try {
    const send = await ports.send();
    const signal = AbortSignal.timeout(10_000);
    const response = await send(`${ports.url()}/api/tool-access/lower`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body, signal,
    });
    if (!response.ok) throw await loweringRefusal({ response, signal, token });
    const text = await readLoweringReply({ response, signal, token });
    if (!confirmsStop({ text })) throw new Error(`tool access lowering refused (${response.status})${refusalReason({ text }, { exactSecrets: [token] })}`);
  } catch (error) { throw loweringFailure({ cause: error }, { exactSecrets: [token] }); }
}
