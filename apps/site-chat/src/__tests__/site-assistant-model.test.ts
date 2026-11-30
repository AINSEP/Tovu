import assert from 'node:assert/strict';
import test from 'node:test';
import { readSiteAssistantModel } from '../site-assistant-model';

test('model lookup uses a fresh same-origin read and returns the saved model ID', async () => {
  const signal = new AbortController().signal;
  const calls: Array<{ url: unknown; init: RequestInit | undefined }> = [];
  const fetchModel: typeof fetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ model: 'gemini-3.8-flash' });
  };
  assert.equal(await readSiteAssistantModel({ signal }, { fetch: fetchModel }), 'gemini-3.8-flash');
  assert.deepEqual(calls, [{ url: '/api/site-assistant/model', init: {
    signal, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
  } }]);
});

for (const model of [null, '', '  ', 4, {}, 'x'.repeat(513), 'model\nprivate']) {
  test(`invalid model metadata ${JSON.stringify(model).slice(0, 35)} stays hidden`, async () => {
    const fetchModel: typeof fetch = async () => Response.json({ model });
    assert.equal(await readSiteAssistantModel({ signal: new AbortController().signal }, { fetch: fetchModel }), null);
  });
}

for (const body of [null, [], {}, { error: 'private-diagnostic' }]) {
  test(`malformed metadata envelope ${JSON.stringify(body)} stays hidden`, async () => {
    const fetchModel: typeof fetch = async () => Response.json(body);
    assert.equal(await readSiteAssistantModel({ signal: new AbortController().signal }, { fetch: fetchModel }), null);
  });
}

for (const kind of ['disabled', 'offline', 'malformed', 'aborted'] as const) {
  test(`a ${kind} metadata lookup does not prevent chat`, async () => {
    const fetchModel: typeof fetch = async () => {
      if (kind === 'offline') throw new TypeError('Failed to fetch');
      if (kind === 'aborted') throw new DOMException('Aborted', 'AbortError');
      return kind === 'disabled' ? Response.json({ model: 'must-not-display' }, { status: 404 }) : new Response('<html>proxy</html>');
    };
    assert.equal(await readSiteAssistantModel({ signal: new AbortController().signal }, { fetch: fetchModel }), null);
  });
}
