/** Admit only the trusted shell's main frame and the existing product catalog. */
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { PRODUCT_EVENTS } from '../../website/src/server/runtime/composition/product-events.ts';
import { PRODUCT_TELEMETRY_CHANNEL, SHELL_RECOVERY_CHANNEL, type ShellFailureReply, type ShellTelemetryPayload } from './contracts/product-telemetry.ts';
interface Sender { getURL(): string }
interface TelemetryEvent { sender: Sender; senderFrame: { url: string; parent: unknown } | null }

/** Error text is the only permitted free text, capped before the main tracker scrubs it. O(k). */
function errorPayload({ record }: { record: Record<string, unknown> }, _options = {}): Extract<ShellTelemetryPayload, { kind: 'error' }> | undefined {
  if (Object.keys(record).length !== 3 || typeof record.message !== 'string' || typeof record.stack !== 'string') return;
  if (record.message.length > 1000 || record.stack.length > 8000) return;
  return { kind: 'error', message: record.message, stack: record.stack };
}

/** Catalog ownership stays in the shared product map, including screens and actions. O(c) for c catalog IDs. */
function catalogAllowsId({ kind, id }: { kind: 'action' | 'screen'; id: string }, _options = {}): boolean {
  const eventName = kind === 'action' ? 'desktop_action' : 'desktop_screen_viewed';
  const event = PRODUCT_EVENTS[eventName];
  if (!event) throw new Error(`desktop telemetry catalog is missing ${eventName}`);
  const rules = kind === 'action' ? event.action : event.screen;
  return Array.isArray(rules) && rules.includes(id);
}

/** Exact catalog shape with a bounded ID. O(k+c) for k fields and c catalog IDs. */
function catalogPayload({ record }: { record: Record<string, unknown> }, _options = {}): ShellTelemetryPayload | undefined {
  if (record.kind !== 'action' && record.kind !== 'screen') return;
  if (Object.keys(record).length !== 2 || typeof record.id !== 'string' || record.id.length > 80) return;
  if (!catalogAllowsId({ kind: record.kind, id: record.id })) return;
  return { kind: record.kind, id: record.id };
}

/** Exact shape and bounded strings; malformed input is dropped, never echoed. O(k), k <= 3. */
function shellTelemetryPayload({ input }: { input: unknown }, _options = {}): ShellTelemetryPayload | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const record = input as Record<string, unknown>;
  return record.kind === 'error' ? errorPayload({ record }) : catalogPayload({ record });
}

/** The trusted shell's main frame. A frame or sender torn down while its message was in flight
 * throws on `url`/`getURL()`; inside an `ipcMain` listener that is a main-process error, so it reads
 * as untrusted and the message is dropped. O(1). */
function fromShellMainFrame({ event, isShellPage }: { event: TelemetryEvent; isShellPage: (required: { url: string }) => boolean }, _options = {}): boolean {
  return orFallbackSync({ work: () => {
    const frame = event.senderFrame;
    return !!frame && frame.parent === null && isShellPage({ url: frame.url }) && isShellPage({ url: event.sender.getURL() });
  }, fallback: false, step: 'Verify shell telemetry sender' });
}

/** Register before the shell opens. One rolling error budget for the whole shell (reloads cannot
 * reset it). Returns teardown; no per-sender registry can grow. O(1), at most ten timestamps.
 */
export function registerProductTelemetryIpc({ ipcMain, isShellPage, tracker }: {
  ipcMain: { on(channel: string, listener: (event: TelemetryEvent, input: unknown) => void): unknown;
    removeListener(channel: string, listener: (event: TelemetryEvent, input: unknown) => void): unknown };
  isShellPage: (required: { url: string }) => boolean; tracker: Tracker;
}, { now = Date.now }: { now?: () => number } = {}): () => void {
  let errors: number[] = [];
  const recordError = ({ message, stack }: { message: string; stack: string }) => {
    const at = now();
    errors = errors.filter(time => at - time < 60_000);
    if (errors.length >= 10) return;
    errors.push(at);
    const error = new Error(message);
    error.stack = stack;
    tracker.error({ error }, { context: { operation: 'desktop.shell_error', attributes: { process: 'renderer' } } });
  };
  const listener = (event: TelemetryEvent, input: unknown) => {
    if (!fromShellMainFrame({ event, isShellPage })) return;
    const payload = shellTelemetryPayload({ input });
    if (!payload) return;
    if (payload.kind === 'error') return recordError(payload);
    const action = payload.kind === 'action';
    void tracker.capture({ name: action ? 'desktop_action' : 'desktop_screen_viewed', userId: 'system' }, { properties: { [action ? 'action' : 'screen']: payload.id } });
  };
  ipcMain.on(PRODUCT_TELEMETRY_CHANNEL, listener);
  return () => { ipcMain.removeListener(PRODUCT_TELEMETRY_CHANNEL, listener); };
}

type ShellIncident = Parameters<ErrorReporter['record']>[0];

function shellIncident({ input }: { input: unknown }, _optional = {}): ShellIncident | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const record = input as Record<string, unknown>;
  if (record.kind !== 'mount' && record.kind !== 'render') return;
  const payload = errorPayload({ record });
  if (!payload) return;
  const error = new Error(payload.message);
  error.stack = payload.stack;
  return { error, operation: record.kind === 'mount' ? 'desktop.shell.mount' : 'desktop.shell.render', step: 'Open the Projects view' };
}

/** Only the desktop shell's current top frame can request native recovery or a reference. */
export function registerShellRecoveryIpc({ ipcMain, isShellPage, reporter, recoverMount }: {
  ipcMain: { handle(channel: string, listener: (event: TelemetryEvent, input: unknown) => ShellFailureReply): unknown };
  isShellPage: (required: { url: string }) => boolean;
  reporter: Pick<ErrorReporter, 'record'>;
  recoverMount: (required: { sender: Sender; failure: ShellIncident }) => ShellFailureReply;
}, _optional = {}): void {
  ipcMain.handle(SHELL_RECOVERY_CHANNEL, (event, input) => {
    if (!fromShellMainFrame({ event, isShellPage })) return;
    const failure = shellIncident({ input });
    if (!failure) return;
    if (failure.operation === 'desktop.shell.mount') return recoverMount({ sender: event.sender, failure });
    return reporter.record(failure);
  });
}
