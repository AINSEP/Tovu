import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Linter } from 'eslint';
import { errorGateConfig } from '../../scripts/check-error-gate.mjs';

/** Use the production parser/options, isolating this rule's diagnostic contract. */
function findings({ code }: { code: string }, _optional = {}) {
  const config = [...errorGateConfig(), { rules: {
    'errors/catch-reads-error': 'off' as const,
    'errors/no-generic-failure-text': 'off' as const,
  } }];
  return new Linter({ configType: 'flat' }).verify(code, config, { filename: 'apps/website/src/failure-text-fixture.ts' }).map(message => {
    assert.equal(message.ruleId, 'errors/failure-text-from-catalog', message.message);
    return message.messageId;
  });
}

for (const [value, expected] of [
  ['""', []], ['"   "', []], ['42', []], ['null', []], ['true', []],
  ['"A"', []], ['"VALIDATION_ERROR_2"', []], [JSON.stringify('A'.repeat(64)), []],
  [JSON.stringify('A'.repeat(65)), ['stateText']], ['"validation_error"', ['stateText']],
  ['"A!"', ['stateText']], ['"2ERROR"', ['stateText']], ['" failure "', ['stateText']],
  ['`  ${e}  `', []], ['`${e} could not save`', ['stateText']],
  ['[,]', []], ['[, "could not save"]', ['stateText']],
  ['{ nested: [false, { message: "could not save" }] }', ['stateText']],
  ['ready ? "OK" : "could not save"', ['stateText']],
  ['ready ? "could not save" : "OK"', ['stateText']],
  ['value || "could not save"', ['stateText']], ['"could not save" + suffix', ['stateText']],
  ['("could not save" as string)', ['stateText']],
  ['("could not save" satisfies string)', ['stateText']],
  ['format("could not save")', []],
] as const) {
  test(`failure words: setError(${value}) produces ${JSON.stringify(expected)}`, () => {
    assert.deepEqual(findings({ code: `try { work(); } catch (e) { setError(${value}); }` }), expected);
  });
}

for (const [call, expected] of [
  ['res.status(499).json({ error: "failed to save" })', []],
  ['res.status(500).json({ error: "failed to save" })', ['serverText']],
  ['res.status(599).json({ error: "failed to save" })', ['serverText']],
  ['res.status(600).json({ error: "failed to save" })', []],
  ['res.status("500").json({ error: "failed to save" })', []],
  ['res.status().json("failed to save")', []],
  ['res.code(500).json("failed to save")', []],
  ['res.json("failed to save")', []],
  ['res.status(500)["json"]("failed to save")', []],
  ['getWriter()("failed to save")', []],
  ['setUploadError("failed to save")', ['stateText']],
  ['store.set({ error: "failed to save" })', ['stateText']],
  ['uploadStore.set("error", "failed to save")', ['stateText']],
  ['store["set"]("error", "failed to save")', []],
  ['cache.set("error", "failed to save")', []],
  ['set("error", "failed to save")', []],
  ['setErrorCode("failed to save")', []],
] as const) {
  test(`failure destination: ${call}`, () => {
    assert.deepEqual(findings({ code: `try { work(); } catch (e) { ${call}; }` }), expected);
  });
}

for (const [code, expected] of [
  ['setError("could not save");', []],
  ['new Error("could not save");', []],
  ['try { work(); } catch (e) { function later() { setError("could not save"); } }', []],
  ['try { work(); } catch (e) { const later = () => new Error("could not save"); }', []],
  ['promise.catch(e => setError("could not save"));', ['stateText']],
  ['promise.catch(function (e) { throw new Error("could not save"); });', ['noCause']],
  ['catcher(e => setError("could not save"));', []],
  ['promise.then(() => {}, e => setError("could not save"));', []],
  ['promise.catch(other, e => setError("could not save"));', []],
  ['try { work(); } catch (e) { new Widget("display words"); }', []],
  ['try { work(); } catch (e) { throw new Widget("display words"); }', ['noCause']],
  ['try { work(); } catch (e) { new errors.CustomError("could not save"); }', ['noCause']],
  ['try { work(); } catch (e) { new errors["CustomError"]("could not save"); }', []],
  ['try { work(); } catch (e) { throw new errors["CustomError"]("could not save"); }', ['noCause']],
  ['try { work(); } catch (e) { throw new Error("FAILED"); }', []],
  ['try { work(); } catch (e) { throw new Error("could not save", { cause: e }); }', []],
  ['try { work(); } catch (e) { throw new Error("could not save", { "cause": e }); }', []],
  ['try { work(); } catch (e) { throw new Error("could not save", { ...options }); }', ['noCause']],
  ['try { work(); } catch (e) { throw new Error("could not save", options); }', ['noCause']],
  ['try { work(); } catch (e) { throw new Error("could not save", { details: e }); }', ['noCause']],
  ['try { JSON.parse(raw); } catch { throw new Error("Invalid document"); }', []],
  ['try { work(); } catch { throw new Error("could not save"); }', ['noCause']],
] as const) {
  test(`failure scope and cause: ${code}`, () => {
    assert.deepEqual(findings({ code }), expected);
  });
}

for (const recorder of ['reporter.record', 'errorReporter.describe', 'logger.warn', 'log.error',
  'observed', 'afterSettled', 'orFallback', 'orFallbackSync', 'bestEffort', 'absentWhen']) {
  test(`a caught value handed to ${recorder} permits sanitised error words`, () => {
    assert.deepEqual(findings({ code: `try { work(); } catch (e) { ${recorder}({ error: e }); throw new Error("could not save"); }` }), []);
  });
}

for (const call of ['reporter.other(e)', 'cache.record(e)', 'logger.other(e)', 'cache.warn(e)',
  'use(e)', 'reporter["record"](e)', 'reporter.record(other)', 'logger.warn(other)']) {
  test(`${call} does not establish that the caught value was recorded`, () => {
    assert.deepEqual(findings({ code: `try { work(); } catch (e) { ${call}; throw new Error("could not save"); }` }), ['noCause']);
  });
}
