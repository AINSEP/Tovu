import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const workflow = (name: string) => load(readFileSync(path.resolve('.github/workflows', name), 'utf8')) as any;
const ci = workflow('ci.yml');
const commands = (name: string) => Object.values<any>(workflow(name).jobs).flatMap(job => job.steps ?? []).map(step => String(step.run ?? ''));

test('every command step in CI still runs after an earlier step fails', () => {
  for (const [name, job] of Object.entries<any>(ci.jobs)) {
    for (const step of job.steps.filter((entry: any) => entry.run)) {
      assert.match(String(step.if ?? ''), /!cancelled\(\)|always\(\)/, `${name}: ${step.name ?? step.run}`);
    }
  }
});

test('the typechecks CI leaves to Jini Published Typecheck run there, on the same events', () => {
  const other = workflow('jini-published-typecheck.yml');
  for (const event of ['push', 'pull_request']) assert.deepEqual(other.on[event], ci.on[event], event);
  for (const command of ['npm run typecheck', 'npm --prefix apps/admin run typecheck']) {
    const runs = (run: string) => run.split('\n').some(line => line.trim() === command || line.trim().startsWith(command + ' >'));
    assert.ok(commands('jini-published-typecheck.yml').some(runs), `${command} must run in Jini Published Typecheck`);
    assert.ok(!commands('ci.yml').some(runs), `${command} must not run a second time in CI`);
  }
});
