import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

test('secret scanner explains a missing git executable before scanning the repository', (t) => {
  const result = runCli({ t, script: 'development/scripts/check-secret-scan.ts', preload: `
const runtime = await import('@jini-ai/agent-runtime');
mock.module('@jini-ai/agent-runtime', { namedExports: { ...runtime, resolveOnPath(required) {
  assert.deepEqual(required, { bin: 'git' }); return null;
} } });
cp.execFileSync = () => assert.fail('git resolution must fail before a command runs');
` });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /git executable is unavailable/);
  assert.doesNotMatch(result.stdout, /OK: no credential/);
});
