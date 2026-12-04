import assert from 'node:assert/strict';
import test from 'node:test';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import disclosure from '../no-caught-response-disclosure.mjs';
import detached from '../observe-detached-callbacks.mjs';
import proof from '../boundary-test-proof.mjs';

function lint({ code, rule }, _optional = {}) {
  const config = { languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { local: { rules: { audit: rule } } }, rules: { 'local/audit': 'error' } };
  return new Linter().verify(code, config).map(message => message.messageId);
}

test('caught aliases reaching HTTP, SSE, IPC, MCP or UI disclosure sinks are reported', () => {
  const sinks = ['res.json({ message: text })', 'res.write(JSON.stringify({ text }))', 'event.reply("fault", { ...caught })',
    'return { isError: true, content: [{ type: "text", text }] }', 'setError(redactSecrets({ text }))',
    'return <p title={caught.stack}>{text}</p>'];
  for (const sink of sinks) {
    assert.equal(lint({ rule: disclosure, code: `function route() {
      try { perform(); } catch (failure) { const caught = failure; const text = String(caught.message); ${sink}; }
    }` }).length, sink.includes('<p') ? 2 : 1, sink);
  }
});

test('approved response projection and typed refusal codes stay valid', () => {
  assert.deepEqual(lint({ rule: disclosure, code: `
    import { discloseIncident } from '@jini-ai/core/errors/disclosure';
    try { perform(); } catch (error) {
      logger.error({ error });
      res.json(discloseIncident({ label: error }));
      if (error instanceof ClientFacingError) res.json({ code: error.code });
      res.json({ error: "Could not save." });
    }
  ` }), []);
  assert.deepEqual(lint({ rule: disclosure, code: 'work.catch(cause => response.send(cause.stack));' }), ['disclosure']);
});

test('detached callback and finally checks allow an explicit owner but require the entire cleanup chain', () => {
  assert.deepEqual(lint({ rule: detached, code: `
    setTimeout(async () => { await work(); });
    emitter.on("ready", async () => work());
    void task.catch(report).finally(cleanup);
    timer.setTimeout(() => runDetached({ work, reporter, operation }));
    void task.finally(cleanup).catch(report);
    await task.finally(cleanup);
  ` }), ['callback', 'callback', 'cleanup']);
});

test('test proof flags matcherless rejection, conditional assertions, bare returns and source-only behavior claims', () => {
  const code = `
    test("check error", async () => { await assert.rejects(run(), "failure detail"); });
    test("test fallback", () => { if (ready) assert.equal(output, expected); });
    test("recovery", () => { if (!ready) return; assert.equal(output, expected); });
    test("responds with a fallback", () => { const source = readFileSync("app.ts"); assert.match(source, /fallback/); });
    test("entry point imports the router", () => { const source = readFileSync("app.ts"); assert.match(source, /import/); });
    test("a no-op stays silent", () => assert.doesNotThrow(() => noop()));
    test("rejects in Vitest", async () => { await expect(run()).rejects; });
  `;
  assert.deepEqual(lint({ rule: proof, code }), ['rejection', 'conditional', 'earlyReturn', 'source', 'rejection']);
});
