import assert from 'node:assert/strict';
import test from 'node:test';
import { Linter } from 'eslint';
import catchReadsError, { createPureParseCheck } from '../catch-reads-error.mjs';
import failureTextFromCatalog from '../failure-text-from-catalog.mjs';

/** Exercise the real rule through ESLint's parser, scope tracking and selector dispatch. */
function findings({ code, filename = 'apps/website/src/example.js' }: { code: string; filename?: string },
  { pureHelpers }: { pureHelpers?: { name: string; module: string }[] } = {}) {
  return new Linter({ configType: 'flat' }).verify(code, [{
    files: ['**/*.js'],
    plugins: { errors: { rules: { 'catch-reads-error': catchReadsError } } },
    rules: { 'errors/catch-reads-error': pureHelpers === undefined ? 'error' : ['error', { pureHelpers }] },
  }], { filename }).map(({ ruleId, messageId, fatal, line }) => ({ ruleId, messageId, fatal: fatal === true, line }));
}

const unread = [{ ruleId: 'errors/catch-reads-error', messageId: 'unread', fatal: false, line: 1 }];

test('parse exemptions distinguish built-ins and value methods from unknown or computed calls', () => {
  for (const expression of ['JSON.parse(text)', 'new URL(text)', 'new Error("shape")', 'text.trim()', 'PATTERN.test(text)', 'text.trim().slice(1)']) {
    assert.deepEqual(findings({ code: `try { ${expression}; } catch { refuse(); }` }), [], expression);
  }
  for (const expression of ['Owner.trim(text)', 'unknown(text)', 'JSON["parse"](text)', 'text["trim"]()', 'new Unknown(text)', '(getParser())(text)']) {
    assert.deepEqual(findings({ code: `try { ${expression}; } catch { refuse(); }` }), unread, expression);
  }
});

test('empty catches are reported even for a parser, and reading the caught value satisfies the rule', () => {
  assert.deepEqual(findings({ code: 'try { JSON.parse(text); } catch {}' }), unread);
  assert.deepEqual(findings({ code: 'try { readFile(); } catch (error) { report(error); }' }), []);
  assert.deepEqual(findings({ code: 'try { readFile(); } catch (error) { refuse(); }' }), unread);
});

test('await, yield and asynchronous iteration disqualify a refusal while synchronous iteration remains pure', () => {
  for (const code of [
    'async function run() { try { await JSON.parse(text); } catch { refuse(); } }',
    'function* run() { try { yield JSON.parse(text); } catch { refuse(); } }',
    'async function run() { try { for await (const value of values) { JSON.parse(value); } } catch { refuse(); } }',
  ]) assert.deepEqual(findings({ code }), unread, code);
  assert.deepEqual(findings({ code: 'try { for (const value of values) { JSON.parse(value); } } catch { refuse(); }' }), []);
});

test('nested function bodies and absent AST children do not taint a synchronous parse refusal', () => {
  const code = 'try { const later = async () => { await readFile(); }; const holes = [,text]; if (text) JSON.parse(text); } catch { refuse(); }';
  assert.deepEqual(findings({ code }), []);
});

test('the shared checker accepts leaf nodes without visitor metadata but still refuses unknown calls', () => {
  // Parser visitor maps may omit childless nodes. The call check must still run before traversal.
  const decisions: boolean[] = [];
  const messages = new Linter({ configType: 'flat' }).verify('try { 7; } catch { refuse(); } try { readFile(); } catch { refuse(); }', [{
    plugins: { probe: { rules: { classify: {
      meta: { schema: [] },
      create(context) {
        const visitorKeys = { ...context.sourceCode.visitorKeys };
        delete visitorKeys.Literal;
        const checker = createPureParseCheck({ context: {
          filename: context.filename, options: [], sourceCode: { visitorKeys },
        } });
        return { CatchClause(handler) { decisions.push(checker.isPureParse({ handler })); } };
      },
    } } } },
    rules: { 'probe/classify': 'error' },
  }]);
  assert.deepEqual(messages, []);
  assert.deepEqual(decisions, [true, false]);
});

test('reviewed pure helpers match normalized relative imports and their defining module only', () => {
  const pureHelpers = [{ name: 'parseShape', module: 'apps/website/src/parser' }];
  const code = 'import { parseShape } from "./parser.js"; try { parseShape(text); } catch { refuse(); }';
  assert.deepEqual(findings({ code }, { pureHelpers }), []);
  assert.deepEqual(findings({ code: code.replace('./parser.js', './other.js') }, { pureHelpers }), unread);
  assert.deepEqual(findings({ code: 'try { parseShape(text); } catch { refuse(); }', filename: 'apps/website/src/parser.js' }, { pureHelpers }), []);
  assert.deepEqual(findings({ code: 'try { parseShape(text); } catch { refuse(); }' }, { pureHelpers }), unread);
});

test('promise catch callbacks must read their argument; non-function or multi-argument calls are ignored', () => {
  for (const code of ['promise.catch();', 'promise.catch(handler);', 'promise.catch(() => {}, other);', 'promise.catch(error => report(error));', 'promise.catch(function (error) { throw error; });']) {
    assert.deepEqual(findings({ code }), [], code);
  }
  for (const code of ['promise.catch(() => refuse());', 'promise.catch(error => refuse());', 'promise.catch(function () {});']) {
    assert.deepEqual(findings({ code }), unread, code);
  }
});

test('the shared parse check refuses an inline promise handler when the catalog rule checks its cause', () => {
  const messages = new Linter({ configType: 'flat' }).verify('promise.catch(() => { throw new Error("Could not load the file"); });', [{
    plugins: { errors: { rules: { 'failure-text-from-catalog': failureTextFromCatalog } } },
    rules: { 'errors/failure-text-from-catalog': 'error' },
  }]);
  assert.deepEqual(messages.map(({ ruleId, messageId, line }) => ({ ruleId, messageId, line })), [
    { ruleId: 'errors/failure-text-from-catalog', messageId: 'noCause', line: 1 },
  ]);
});
