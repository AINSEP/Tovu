import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test, { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findRuleCopyDrift } from '../check-error-rule-copies.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const names = ['catch-reads-error.mjs', 'failure-text-from-catalog.mjs', 'no-generic-failure-text.mjs'];
const lockPath = path.join(root, 'development/eslint-rules/error-gate-rules.lock.json');
let sequence = 0;

function fixture({ t }, { originals = false, missing, changed, drift, update = false, defaultJini = false } = {}) {
  const argv = process.argv, exitCode = process.exitCode, jiniDir = process.env.JINI_PACKAGES_DIR;
  t.after(() => {
    process.argv = argv; process.exitCode = exitCode;
    if (jiniDir === undefined) delete process.env.JINI_PACKAGES_DIR; else process.env.JINI_PACKAGES_DIR = jiniDir;
  });
  const jiniRules = defaultJini ? path.resolve(root, '../Jini/scripts/eslint-rules/errors') : path.join(root, 'fixture-jini/scripts/eslint-rules/errors');
  if (defaultJini) delete process.env.JINI_PACKAGES_DIR;
  else process.env.JINI_PACKAGES_DIR = path.join(root, 'fixture-jini/packages');
  const files = new Map(), hashes = {}, writes = [], logs = [], errors = [];
  for (const name of names) {
    const bytes = Buffer.from(`export const rule = '${name}';\n`);
    hashes[name] = createHash('sha256').update(bytes).digest('hex');
    if (name !== missing) files.set(path.join(root, 'development/eslint-rules', name), name === changed ? Buffer.from('changed copy') : bytes);
    if (originals) files.set(path.join(jiniRules, name), name === drift ? Buffer.from('new upstream') : bytes);
  }
  const lock = { source: 'jini-fixture-sha', files: hashes };
  files.set(lockPath, Buffer.from(JSON.stringify(lock)));
  const filesystem = mock.module('node:fs', { namedExports: {
    existsSync: target => files.has(target) || (target === jiniRules && originals),
    readFileSync: (target, encoding) => {
      assert.ok(files.has(target), `unexpected filesystem read ${target}`);
      return encoding ? files.get(target).toString(encoding) : files.get(target);
    },
    writeFileSync: (target, value) => { assert.equal(target, lockPath); files.set(target, Buffer.from(value)); writes.push([target, value]); },
  } });
  t.after(() => filesystem.restore());
  // A fresh module instance exercises main for each CLI invocation; only URL conversion of argv[1]
  // supplies that instance's query suffix. The source and filesystem path decisions remain real.
  const url = new URL(`../check-error-rule-copies.mjs?cli-${sequence++}`, import.meta.url);
  const scriptPath = fileURLToPath(url);
  const urls = mock.module('node:url', { namedExports: { fileURLToPath,
    pathToFileURL: target => { assert.equal(target, scriptPath); return url; },
  } });
  t.after(() => urls.restore());
  process.argv = [process.execPath, scriptPath, ...(update ? ['--update'] : [])];
  t.mock.method(console, 'log', line => logs.push(line));
  t.mock.method(console, 'error', line => errors.push(line));
  return { url, files, lock, writes, logs, errors };
}

test('rule-copy CLI accepts matching hashes without an upstream checkout', async t => {
  const f = fixture({ t }, { defaultJini: true });
  const module = await import(f.url.href);
  assert.deepEqual(module.ruleFiles, names);
  assert.equal(process.exitCode, 0);
  assert.deepEqual(f.logs, ['Error-gate rule copies match their recorded hashes (no Jini checkout beside this repository; originals not compared).']);
  assert.deepEqual(f.errors, []); assert.deepEqual(f.writes, []);
});

test('rule-copy CLI compares the available Jini originals as well as recorded hashes', async t => {
  const f = fixture({ t }, { originals: true });
  await import(f.url.href);
  assert.equal(process.exitCode, 0);
  assert.deepEqual(f.logs, ['Error-gate rule copies match their recorded hashes and the Jini originals.']);
  assert.deepEqual(f.errors, []); assert.deepEqual(f.writes, []);
});

test('rule-copy CLI reports every distinct missing, edited and upstream-drifted rule', async t => {
  const f = fixture({ t }, { originals: true, missing: names[0], changed: names[1], drift: names[2] });
  await import(f.url.href);
  assert.equal(process.exitCode, 1);
  assert.deepEqual(f.errors, [
    'catch-reads-error.mjs is missing from development/eslint-rules/. Copy it from Jini scripts/eslint-rules/errors/.',
    'failure-text-from-catalog.mjs does not match the hash recorded in development/eslint-rules/error-gate-rules.lock.json. Rules are edited in Jini and copied here; do not edit the copy.',
    'failure-text-from-catalog.mjs differs from Jini scripts/eslint-rules/errors/failure-text-from-catalog.mjs. Copy the Jini file here and run this script with --update.',
    'no-generic-failure-text.mjs differs from Jini scripts/eslint-rules/errors/no-generic-failure-text.mjs. Copy the Jini file here and run this script with --update.',
  ]);
  assert.deepEqual(f.logs, []); assert.deepEqual(f.writes, []);
});

test('rule-copy CLI update records current copy hashes while preserving the source identity', async t => {
  const f = fixture({ t }, { changed: names[1], update: true });
  await import(f.url.href);
  assert.equal(process.exitCode, 0);
  assert.equal(f.writes.length, 1);
  const saved = JSON.parse(f.files.get(lockPath).toString('utf8'));
  assert.deepEqual(saved, { source: 'jini-fixture-sha', files: {
    ...f.lock.files, [names[1]]: createHash('sha256').update('changed copy').digest('hex'),
  } });
  assert.equal(f.writes[0][1], `${JSON.stringify(saved, null, 2)}\n`);
  assert.deepEqual(f.logs, ['Recorded 3 rule hashes in development/eslint-rules/error-gate-rules.lock.json.']);
  assert.deepEqual(f.errors, []);
});

test('rule-copy drift allows a partially available originals catalog without hiding copy hash drift', () => {
  const copies = Object.fromEntries(names.map(name => [name, Buffer.from(name)]));
  const lock = { files: Object.fromEntries(names.map(name => [name, createHash('sha256').update(name).digest('hex')])) };
  assert.deepEqual(findRuleCopyDrift({ copies, lock }, { originals: { [names[0]]: Buffer.from(names[0]) } }), []);
  lock.files[names[2]] = 'stale hash';
  assert.deepEqual(findRuleCopyDrift({ copies, lock }), [
    'no-generic-failure-text.mjs does not match the hash recorded in development/eslint-rules/error-gate-rules.lock.json. Rules are edited in Jini and copied here; do not edit the copy.',
  ]);
});

test('importing the rule-copy library without argv[1] does not run its CLI', async t => {
  const argv = process.argv, exitCode = process.exitCode;
  t.after(() => { process.argv = argv; process.exitCode = exitCode; });
  process.argv = [process.execPath];
  const module = await import(new URL('../check-error-rule-copies.mjs?library-only', import.meta.url).href);
  assert.deepEqual(module.ruleFiles, names);
  assert.equal(process.exitCode, exitCode);
});
