import { decodeSseFrames } from '@jini-ai/core/primitives';

async function* responseChunks({ reader }: { reader: ReadableStreamDefaultReader<Uint8Array> }, _optional = {}) {
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Delay only the real server terminal; preserve event data, event names and frame IDs. */
export function holdVisitorTerminal({ response, release, held }: {
  response: Response; release: Promise<void>; held: () => void;
}, _optional = {}): Response {
  if (!response.body) throw new Error('The visitor chat response has no stream to gate');
  const reader = response.body.getReader();
  const frames = decodeSseFrames({ source: responseChunks({ reader }) });
  let cancelled = false;
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => { stop = resolve; });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await frames.next();
      if (cancelled) return;
      if (next.done) { controller.close(); return; }
      const frame = next.value;
      if (frame.data && (JSON.parse(frame.data) as { type?: string }).type === 'RUN_FINISHED') {
        held();
        await Promise.race([release, stopped]);
      }
      if (cancelled) return;
      const fields = [...(frame.id === undefined ? [] : [`id: ${frame.id}`]),
        ...(frame.event === null ? [] : [`event: ${frame.event}`]),
        ...frame.data.split('\n').map(line => `data: ${line}`)];
      controller.enqueue(new TextEncoder().encode(`${fields.join('\n')}\n\n`));
    },
    async cancel(reason) {
      cancelled = true; stop();
      await reader.cancel(reason).catch(() => undefined);
      await frames.return(undefined);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}
