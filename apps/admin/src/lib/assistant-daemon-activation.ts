import { activateAssistantDaemon as activateDaemon, prepareAssistantPageBinding as prepareBinding } from "@jini-ai/admin/shell/lib/assistant-daemon-activation";

const ACTIVATION_ATTEMPTS = 3;
const ACTIVATION_RETRY_DELAY_MS = 1_000;

/** Both dock prewarm and first send demand Tovu's authenticated frontend-session service.
 *
 * On a busy machine the assistant's service can take longer to start than one activation request
 * waits (30 s on the server, 35 s here). The server keeps starting it after that deadline, so the
 * same request is sent again, a bounded number of times, instead of failing the first message.
 * Activation creates nothing, so repeating it is safe. Every other refusal fails at once.
 *
 * @complexity O(1): at most {@link ACTIVATION_ATTEMPTS} sequential requests.
 */
export async function activateAssistantDaemon(requiredArgs: { signal?: AbortSignal | undefined }, optionalArgs: { request?: typeof fetch; wait?: typeof waitBeforeRetry } = {}): Promise<void> {
  const { wait = waitBeforeRetry, ...options } = optionalArgs;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await activateDaemon({ ...requiredArgs, endpoint: "/api/frontend-sessions/activate" }, options);
    } catch (error) {
      if (attempt >= ACTIVATION_ATTEMPTS || !serviceMayStillBeStarting({ error })) throw error;
      await wait({ delayMs: ACTIVATION_RETRY_DELAY_MS, signal: requiredArgs.signal });
    }
  }
}

/** True for the two ways a slow start reaches the browser: the server's "not ready" refusal, or
 * this request's own deadline. A known-failed service has its own code and is not retried. */
function serviceMayStillBeStarting({ error }: { error: unknown }): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { name?: unknown } | undefined;
  return cause?.name === "TimeoutError" || /\bAGENT_DAEMON_UNAVAILABLE\b/.test(error.message);
}

/** Pause between attempts; a caller's Stop ends the pause with its own reason. */
function waitBeforeRetry({ delayMs, signal }: { delayMs: number; signal?: AbortSignal | undefined }): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = (): void => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, delayMs);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Keep the host endpoint policy identical for page actions and assistant sends. */
export function prepareAssistantPageBinding(requiredArgs: Omit<Parameters<typeof prepareBinding>[0], "activate">, optionalArgs: Parameters<typeof prepareBinding>[1] & { activate?: typeof activateAssistantDaemon } = {}): Promise<string | undefined> {
  const { activate = activateAssistantDaemon, ...options } = optionalArgs;
  return prepareBinding({ ...requiredArgs, activate }, options);
}
