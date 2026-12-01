import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import path from 'node:path';

test('release guard fails closed and prints the checker diagnostic when link inspection fails', async t => {
  const directory = process.cwd();
  const manifestPath = path.join(directory, 'package.json');
  const messages = [];
  const failure = new Error('guard exited with status 1');
  t.mock.module('node:fs', { defaultExport: { ...fs }, namedExports: { ...fs,
    readFileSync: (file, ...args) => String(file) === manifestPath ? '{"dependencies":{}}' : fs.readFileSync(file, ...args),
  } });
  t.mock.module('@jini-ai/devops/checks/published-types', { namedExports: {
    check: async ({ projects, scope }) => {
      assert.deepEqual(projects, [{ key: 'build', mode: 'links', directory, manifestPath }]);
      assert.equal(scope, '@jini-ai');
      return { projects: [{ status: 'error', output: 'permission denied while inspecting node_modules' }] };
    },
  } });
  t.mock.method(console, 'error', message => { messages.push(message); });
  t.mock.method(process, 'exit', status => { assert.equal(status, 1); throw failure; });
  await assert.rejects(import('../check-no-linked-jini.mjs'), error => error === failure);
  assert.deepEqual(messages, [
    `\nBuild blocked: could not check ${directory} for npm-linked @jini-ai/* packages: permission denied while inspecting node_modules\n`,
  ]);
});
