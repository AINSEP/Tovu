import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const DIR = path.resolve('development/e2e/journeys');
const { jobs } = load(readFileSync(path.resolve('.github/workflows/nightly.yml'), 'utf8')) as any;
const PHONE_CONFIG = 'development/playwright.mobile-visual.config.ts';
// Every test in these needs a real model, account or deployment target.
const LIVE_ONLY = ['assistant-chat.pins', 'assistant-live.pins', 'credential-card-safety.pins', 'deployment-live.pins']
  .map(name => `${name}.journey.ts`);

const files = readdirSync(DIR).filter(name => /\.(journey|visual)\.ts$/.test(name));
const comparesScreenshots = (name: string) => existsSync(path.join(DIR, `${name}-snapshots`))
  || readFileSync(path.join(DIR, name), 'utf8').includes('toHaveScreenshot(');
const groups: { os: string; command: string }[] = jobs.journeys.strategy.matrix.include;
const scheduled = (os: string): string[] => groups.filter(group => group.os.startsWith(os)).flatMap(group =>
  group.command.includes(PHONE_CONFIG) ? ['mobile-visual.visual.ts'] : group.command.match(/\S+\.journey\.ts/g) ?? []);

test('every journey file is scheduled, screenshot files on macOS and the rest on Linux', () => {
  const runnable = files.filter(name => !LIVE_ONLY.includes(name));
  assert.deepEqual([...new Set(scheduled('macos'))].sort(), runnable.filter(comparesScreenshots).sort());
  assert.deepEqual(scheduled('ubuntu').sort(), runnable.filter(name => !comparesScreenshots(name)).sort());
});

test('a file left out of the schedule is one that needs a real service', () => {
  for (const name of LIVE_ONLY) assert.match(readFileSync(path.join(DIR, name), 'utf8'), /@real-service/, name);
});

test('the admin screenshot shards add up to the whole file', () => {
  const shards = groups.flatMap(group => group.command.match(/--shard=\d+\/\d+/) ?? []);
  assert.deepEqual(shards, shards.map((_, index) => `--shard=${index + 1}/${shards.length}`));
});

test('one failing journey group does not stop the others', () => {
  assert.equal(jobs.journeys.strategy['fail-fast'], false);
});

// A job cut off by its own limit prints no failures and uploads nothing.
test('a slow journey group still reports: the run ends before its step, and the step before the job', () => {
  const job = jobs.journeys;
  const run = job.steps.find((step: any) => step.name === 'Run the journeys');
  const runMinutes = Number(run.run.match(/--global-timeout=(\d+)/)?.[1]) / 60_000;
  assert.ok(runMinutes < run['timeout-minutes'], 'Playwright stops itself, and prints its failures, before the step is killed');
  assert.ok(run['timeout-minutes'] < job['timeout-minutes'], 'the step ends before the job does');
  const upload = job.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.if, '${{ !cancelled() }}', 'results upload after a failed or timed-out run');
});
