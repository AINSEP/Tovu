import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let importId = 0;
const root = fileURLToPath(new URL('../../../', import.meta.url));

function policy({ limits = {}, pathExclusions = [], entries = [] } = {}) {
  return { limits: { functionLines: 80, functionWarnLines: 50, fileLines: 500, ...limits }, pathExclusions, entries };
}

async function loadConfig({ t, data }) {
  const policyUrl = new URL('../size-exceptions.json', import.meta.url).href;
  t.mock.module('node:fs', { defaultExport: { ...fs }, namedExports: { ...fs,
    readFileSync: (file, ...args) => String(file) === policyUrl ? JSON.stringify(data) : fs.readFileSync(file, ...args),
  } });
  // Each policy must be validated afresh; ESM otherwise reuses the first successful import.
  return import(`../size-eslint.config.mjs?policy=${++importId}`);
}

for (const limits of [{ functionLines: 79 }, { functionWarnLines: 51 }, { fileLines: 501 }]) {
  test(`size config rejects a changed owner limit ${JSON.stringify(limits)}`, async t => {
    await assert.rejects(loadConfig({ t, data: policy({ limits }) }), {
      name: 'Error', message: 'Size limits must match the owner-approved warn 50, error 80, file 500 policy.',
    });
  });
}

for (const reason of [undefined, 42, '', ' \n ']) {
  for (const collection of ['entries', 'pathExclusions']) {
    test(`size config rejects ${collection} with reason ${JSON.stringify(reason)}`, async t => {
      await assert.rejects(loadConfig({ t, data: policy({ [collection]: [{ repo: 'tovu', reason }] }) }), {
        name: 'Error', message: 'Size exceptions require a reason.',
      });
    });
  }
}

for (const identity of [undefined, 12, 'outer#1.wrong#1', 'outer#1.save', 'outer#1.save#x']) {
  test(`size config rejects an invalid function identity ${JSON.stringify(identity)}`, async t => {
    await assert.rejects(loadConfig({ t, data: policy({ entries: [
      { repo: 'tovu', function: 'save', identity, reason: 'Owner-reviewed registration table' },
    ] }) }), { name: 'Error', message: 'Function exceptions require the matching qualified identity.' });
  });
}

test('size config applies only host and shared exclusions and keeps editor and gate limits distinct', async t => {
  const config = await loadConfig({ t, data: policy({
    pathExclusions: [
      { repo: 'tovu', pattern: '^apps/admin/src/local\\.ts$', reason: 'Host fixture' },
      { repo: '*', pattern: '\\.generated\\.ts$', reason: 'Generated fixture' },
      { repo: 'jini', pattern: 'ordinary', reason: 'Other repository fixture' },
    ],
    entries: [
      { repo: 'tovu', file: 'table.ts', reason: 'Data table' },
      { repo: 'jini', function: 'external', reason: 'Other repository fixture' },
      { repo: 'tovu', function: 'save', identity: 'outer#1.save#2', reason: 'Registration table' },
    ],
  }) });
  const editor = config.sizeConfig[0];
  const gate = config.default[1];
  assert.deepEqual(editor.rules, {
    'max-lines-per-function': ['warn', { max: 50, skipBlankLines: true, skipComments: true, IIFEs: true }],
    'max-lines': ['error', { max: 500, skipBlankLines: true, skipComments: true }],
  });
  assert.deepEqual(gate.rules, { ...editor.rules,
    'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true }],
  });
  const excluded = config.default[0].ignores.at(-1);
  assert.equal(excluded(path.join(root, 'apps/admin/src/local.ts')), true);
  assert.equal(excluded(path.join(root, 'apps/website/src/schema.generated.ts')), true);
  assert.equal(excluded(path.join(root, 'apps/admin/src/ordinary.ts')), false);
  assert.equal(excluded(path.join(root, 'apps/admin/src/local.ts.extra')), false);
  assert.equal(editor.ignores.at(-1), excluded);
  assert.equal(gate.ignores.at(-1), excluded);
});
