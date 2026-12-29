import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';

const workflow = load(readFileSync(new URL('../../../.github/workflows/desktop-release.yml', import.meta.url), 'utf8')) as any;

test('release tag pushes require the packaged two-site gate', () => {
  // cd81769e08 (owner CI rule, 2026-12-19: no second run of the same checks): a branch push no longer
  // starts this workflow, so only a desktop tag (or a manual dispatch) can cut a release.
  assert.equal(workflow.on.push.branches, undefined, 'a branch push must never start a release workflow');
  assert.deepEqual(workflow.on.push.tags, ['desktop-v*']);
  const gate = workflow.jobs['assistant-gate'];
  assert.equal(gate['runs-on'], 'macos-15');
  assert.ok(gate['timeout-minutes'] <= 20, 'gate must have a finite CI budget');
  const commands = gate.steps.map((step: any) => step.run ?? '').join('\n');
  // `npm run dist` (= electron-builder): apps/desktop is a root workspace, so the binary lives in an
  // ancestor node_modules/.bin, which `npm run` adds deterministically.
  assert.match(commands, /npm run dist -- --mac --arm64 --dir --publish never/);
  assert.match(commands, /e2e:desktop:app.*two-sites-assistant\.desktop\.ts.*shared-agent-daemon\.desktop\.ts/);
  assert.match(commands, /quality:site-identity/);
  assert.ok(workflow.jobs.build.needs.includes('assistant-gate'), 'release builds must wait for the packaged gate');
  assert.ok(workflow.jobs.release.needs.includes('assistant-gate'), 'draft release creation must wait for the packaged gate');
  assert.match(workflow.jobs.release.if, /refs\/tags\/desktop-v/);
  assert.ok(!gate['continue-on-error'], 'gate failures must block release');
});

// bug#1185: the desktop unit suite compiled the real Swift helper and timed out on busy machines,
// while Linux CI skipped it. The Mac release gate is the only place that has to run it.
test('the Mac release gate, not the desktop unit suite, compiles the real Swift speech helper', () => {
  const step = workflow.jobs['assistant-gate'].steps.find((entry: any) => /smoke:speech-helper/.test(String(entry.run ?? '')));
  assert.equal(step?.['working-directory'], 'apps/desktop');
  assert.equal(step['continue-on-error'], undefined, 'a broken helper must block the release');
  const unitTest = readFileSync(new URL('../../../apps/desktop/src/speech/mac-on-device-transcriber.test.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(unitTest, /node:child_process/, 'the unit test must not start a real compiler');
});

test('manual dispatch from main with a desktop tag runs the gate and every release job', () => {
  for (const job of ['assistant-gate', 'gates', 'build', 'store-identity', 'release']) {
    assert.match(workflow.jobs[job].if, /github.event_name == 'workflow_dispatch' && startsWith\(inputs.tag, 'desktop-v'\)/);
  }
});

test('manual dry-run dispatch keeps unsigned checks and excludes signing, Store and draft release jobs', () => {
  const input = workflow.on.workflow_dispatch.inputs.dry_run;
  assert.equal(input.type, 'boolean', 'the rehearsal input must be Boolean');
  assert.equal(input.default, false, 'manual releases must default to the existing release behavior');
  for (const job of ['assistant-gate', 'gates']) {
    assert.match(workflow.jobs[job].if, /github.event_name == 'workflow_dispatch' && startsWith\(inputs.tag, 'desktop-v'\)/, 'a valid supplied desktop tag must keep unsigned checks eligible');
    assert.doesNotMatch(workflow.jobs[job].if, /inputs\.dry_run/, 'unsigned checks must remain eligible during rehearsal');
  }
  for (const job of ['build', 'store-identity', 'win-x64-store', 'release']) {
    // The draft-PR guard (cd81769e08) sits in front; the dry-run exclusion must still wrap the whole remaining condition.
    assert.match(workflow.jobs[job].if, /^github\.event\.pull_request\.draft != true && \(!inputs\.dry_run && \(.+\)\)$/, 'rehearsal must exclude the entire signing, Store or release condition');
  }
});

test('the autonomous release chain stops at a draft without adding a prerelease or Latest promotion gate', () => {
  const commands = workflow.jobs.release.steps.map((step: any) => step.run ?? '').join('\n');
  assert.match(commands, /gh release create .*--draft/);
  assert.doesNotMatch(commands, /--prerelease|--latest=false|gh release edit/);
});

// 2026-11-13: a bare `npx vite build` in apps/site-chat runs only the main config and ships no
// site-assistant-loader.js or vanilla bundle, so packaged sites showed no chat bubble.
test('every site-chat build in the release workflow runs the full npm build (all three vite configs)', () => {
  const commands = Object.values(workflow.jobs).flatMap((job: any) => job.steps ?? [])
    .map((step: any) => String(step.run ?? ''))
    .filter((run: string) => run.includes('apps/site-chat'));
  assert.ok(commands.length >= 3, 'expected the gate, matrix and Windows builds to build site-chat');
  for (const run of commands) {
    assert.match(run, /\(\s*cd apps\/site-chat\s+npm ci\s+npm run build\s*\)/, run);
  }
});

// 2026-11-29: build_only proves a candidate (all rows signed and verified, manifests merged,
// checksums checked) from any branch without creating a release, draft or tag.
test('build_only runs every job and check but skips only the draft-release step', () => {
  const input = workflow.on.workflow_dispatch.inputs.build_only;
  assert.equal(input.type, 'boolean');
  assert.equal(input.default, false, 'a manual release must still draft by default');
  for (const job of Object.values(workflow.jobs) as any[]) assert.doesNotMatch(String(job.if ?? ''), /build_only/, 'no job may be skipped by build_only');
  const steps = workflow.jobs.release.steps;
  const draft = steps.find((step: any) => step.name === 'Draft release');
  assert.equal(draft.if, '${{ !inputs.build_only }}');
  const mutating = steps.filter((step: any) => /gh release|gh api|git tag|git push/.test(String(step.run ?? '')));
  assert.deepEqual(mutating.map((step: any) => step.name), ['Draft release'], 'only the gated draft step may touch releases or tags');
  const checks = steps.filter((step: any) => /merge-latest-mac|sha256sum -c/.test(String(step.run ?? '')));
  assert.equal(checks.length, 2, 'the manifest merge and checksum checks run in build_only too');
  for (const step of checks) assert.equal(step.if, undefined);
});

test('no release job installs apps/desktop on its own: it is a root workspace with one lockfile', () => {
  const runs = Object.values(workflow.jobs).flatMap((job: any) => job.steps ?? []).map((step: any) => String(step.run ?? '')).join('\n');
  assert.doesNotMatch(runs, /--prefix apps\/desktop/);
  assert.doesNotMatch(runs, /npx electron-builder/);
  const setups = Object.values(workflow.jobs).flatMap((job: any) => job.steps ?? []).map((step: any) => String(step.with?.['cache-dependency-path'] ?? ''));
  for (const paths of setups) assert.doesNotMatch(paths, /apps\/desktop\/package-lock/);
});

test('the Linux gates job installs headless Chromium without a system package install', () => {
  const step = workflow.jobs.gates.steps.find((entry: any) => entry.id === 'browser');
  assert.equal(step?.run, 'npx playwright install --only-shell chromium');
  assert.equal(step['timeout-minutes'], 10, 'a stuck download must not use up the whole job');
});
