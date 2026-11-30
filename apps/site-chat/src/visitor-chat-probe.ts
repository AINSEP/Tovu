import { createSiteAssistantTransport } from './site-assistant-transport';
import type { VisitorChatDiagnostic } from './site-assistant-diagnostics';

const ORIGIN_ERROR = 'Visitor probe needs an HTTP(S) origin without credentials, path, query or fragment.';

function probeOrigin({ origin }: { origin: string }, _optional = {}): URL {
  let target: URL;
  try { target = new URL(origin); } catch { throw new Error(ORIGIN_ERROR); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
    || target.pathname !== '/' || target.search || target.hash) throw new Error(ORIGIN_ERROR);
  return target;
}

/**
 * One explicit cloud diagnostic turn through the real Tovu transport. No page binding, stored
 * transcript, admin credential, raw-body retention or retry. This is a harness, not a widget entry.
 */
export async function probeVisitorChat({ origin, prompt }: { origin: string; prompt: string }, options: {
  fetch?: typeof fetch; signal?: AbortSignal; idleTimeoutMs?: number;
} = {}): Promise<VisitorChatDiagnostic> {
  const target = probeOrigin({ origin });
  const fetchChat = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  let evidence: VisitorChatDiagnostic | undefined;
  let complete!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  const transport = createSiteAssistantTransport({}, {
    fetch: (input, init) => fetchChat(new URL(String(input), target), init),
    idleTimeoutMs: options.idleTimeoutMs,
    onDiagnostic: entry => { evidence = entry; },
  });
  await transport.startRun({
    history: [{ id: crypto.randomUUID(), role: 'user', content: prompt }],
    signal: options.signal ?? new AbortController().signal,
  }, { onEvent: () => {}, onError: () => {}, onDone: () => complete() });
  await done;
  if (!evidence) throw new Error('Visitor probe completed without a transport diagnostic. Check the diagnostic sink wiring.');
  return evidence;
}
