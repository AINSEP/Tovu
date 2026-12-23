import type { ToolAccessChange } from '@jini-ai/core/contracts/site/daemon';
import { assistantDaemonToken } from '../../lifecycle/assistant-daemon-connection.js';
import { getAgentDaemonUrl } from '../../lifecycle/agent-daemon-port.js';
import type { DaemonCallOptions } from './assistant-daemon-client.js';

import { ToolAccessLoweringError } from '@jini-ai/core/tool-access-change';
import { readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { redactedFailureText } from '@tovu/contracts/diagnostics-redaction';

import { refusalReason } from '../../../inbound/shared/refusal-reason.js';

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
function loweringFailure({ cause }: { cause: unknown }): ToolAccessLoweringError {
  console.warn('[assistant] tool access was not lowered:', redactedFailureText({ error: cause }));
  return Object.assign(new ToolAccessLoweringError(), { cause });
}

/** Whether the reply certifies the stop. A body that is not JSON does not. */
function confirmsStop({ text }: { text: string }): boolean {
  try { return (JSON.parse(text) as { ok?: unknown } | null)?.ok === true; } catch { return false; }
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
    const response = await send(`${ports.url()}/api/tool-access/lower`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body, signal: AbortSignal.timeout(10_000),
    });
    const { text } = await readFetchResponseText({ response, maxResponseBytes: MAX_LOWERING_REPLY_BYTES, result: 'details', onLimit: 'truncate' });
    if (!response.ok || !confirmsStop({ text })) throw new Error(`tool access lowering refused (${response.status})${refusalReason({ text })}`);
  } catch (error) { throw loweringFailure({ cause: error }); }
}
