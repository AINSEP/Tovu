import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

// Preload only in the child CLI. Its real parser/linter/entry point stay intact;
// the Git boundary is finite and rejects every unplanned command.
const { responses, trace, repo } = JSON.parse(readFileSync(process.env.TOVU_TEST_GIT_PLAN, 'utf8'));
const calls = [];
childProcess.execFileSync = (bin, args, options) => {
  assert.equal(bin, 'git');
  assert.deepEqual(options, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const key = JSON.stringify(args);
  assert.equal(Object.hasOwn(responses, key), true, `Unexpected Git request: ${key}`);
  calls.push(args);
  writeFileSync(trace, JSON.stringify(calls));
  const response = responses[key];
  if (response.error) throw new Error(response.error);
  return response.text;
};
syncBuiltinESMExports();
