import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { probeVisitorChat } from '../visitor-chat-probe';

const frame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;

describe('one-attempt visitor chat cloud probe', () => {
  it('uses the real transport and returns redacted refusal evidence without a retry', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const evidence = await probeVisitorChat({ origin: 'https://site.example', prompt: 'PRIVATE_PROMPT' }, {
      fetch: async (input, init) => {
        requests.push({ url: String(input), init });
        return Response.json({ error: 'PRIVATE_MESSAGE', errorId: 'incident-44' }, { status: 503 });
      },
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url, 'https://site.example/api/site-assistant/chat');
    assert.equal(new Headers(requests[0]!.init?.headers).get('accept'), 'text/event-stream; agui=1');
    assert.equal(requests[0]!.init?.redirect, 'error');
    assert.equal(evidence.responseStatus, 503);
    assert.equal(evidence.errorId, 'incident-44');
    assert.equal(evidence.failure, 'http-refusal');
    assert.doesNotMatch(JSON.stringify(evidence), /PRIVATE_|site\.example/);
  });

  it('keeps partial-answer evidence when the real stream loses its terminal', async () => {
    const evidence = await probeVisitorChat({ origin: 'http://localhost:3000', prompt: 'PRIVATE_PROMPT' }, {
      fetch: async (_input, init) => {
        const { threadId, runId } = JSON.parse(String(init?.body)) as { threadId: string; runId: string };
        return new Response(frame({ type: 'RUN_STARTED', threadId, runId })
          + frame({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'PRIVATE_TAIL' }));
      },
    });
    assert.equal(evidence.outcome, 'failed');
    assert.equal(evidence.failure, 'missing-terminal');
    assert.equal(evidence.replyCharacters, 'PRIVATE_TAIL'.length);
    assert.equal(evidence.eventCount, 2);
    assert.doesNotMatch(JSON.stringify(evidence), /PRIVATE_/);
  });

  it('an already cancelled probe sends no request and still returns a stopped report', async () => {
    let calls = 0;
    const signal = AbortSignal.abort();
    const evidence = await probeVisitorChat({ origin: 'https://site.example', prompt: 'hello' }, {
      signal, fetch: async () => { calls += 1; throw new Error('must not send'); },
    });
    assert.equal(calls, 0);
    assert.equal(evidence.outcome, 'stopped');
    assert.equal(evidence.responseStatus, null);
  });

  for (const origin of ['file:///tmp/site', 'https://owner:secret@site.example', 'https://site.example/path', 'https://site.example/?key=secret']) {
    it(`rejects a non-origin target before sending (${new URL(origin).protocol})`, async () => {
      let calls = 0;
      await assert.rejects(probeVisitorChat({ origin, prompt: 'hello' }, {
        fetch: async () => { calls += 1; throw new Error('must not send'); },
      }), /HTTP\(S\) origin/);
      assert.equal(calls, 0);
    });
  }
});
