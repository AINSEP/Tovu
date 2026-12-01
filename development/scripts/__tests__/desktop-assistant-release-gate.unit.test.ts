import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';

interface ReleaseStep {
  name?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}

interface ReleaseJob {
  if: string;
  needs: string[];
  steps: ReleaseStep[];
  'runs-on': string;
  'timeout-minutes': number;
  'continue-on-error'?: boolean;
}

interface ReleaseWorkflow {
  on: {
    push: { branches: string[]; tags: string[] };
    workflow_dispatch: { inputs: Record<string, { type: string; default: boolean }> };
  };
  jobs: Record<string, ReleaseJob>;
}

const workflow = load(readFileSync(new URL('../../../.github/workflows/desktop-release.yml', import.meta.url), 'utf8')) as ReleaseWorkflow;
const releaseGuideUrl = new URL('../../../apps/desktop/RELEASING.md', import.meta.url);

test('release and release-branch pushes require the packaged two-site gate', () => {
  assert.deepEqual(workflow.on.push.branches, ['release/*']);
  assert.deepEqual(workflow.on.push.tags, ['desktop-v*']);
  const gate = workflow.jobs['assistant-gate'];
  assert.equal(gate['runs-on'], 'macos-15');
  assert.ok(gate['timeout-minutes'] <= 20, 'gate must have a finite CI budget');
  const commands = gate.steps.map((step) => step.run ?? '').join('\n');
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
    assert.match(workflow.jobs[job].if, /^\$\{\{ !inputs\.dry_run && \(.+\) \}\}$/, 'rehearsal must exclude the entire signing, Store or release condition');
  }
});

test('the autonomous release chain stops at a draft and cannot publish or promote the candidate', () => {
  const commands = workflow.jobs.release.steps.map((step) => step.run ?? '').join('\n');
  assert.match(commands, /gh release create .*--draft/);
  // Prerelease metadata on a draft is safe; publication and Latest remain separate operator actions.
  assert.doesNotMatch(commands, /--draft=false|--latest(?:=true)?(?:\s|$)|gh release edit/);
});

test('the release guide publishes a non-Latest prerelease before smoke evidence and owner promotion', () => {
  const guide = readFileSync(releaseGuideUrl, 'utf8');
  const prerelease = 'gh release edit "$TAG" --draft=false --prerelease --latest=false';
  const smoke = '## Record the candidate smoke results';
  const promotion = 'gh release edit "$TAG" --prerelease=false --latest';
  assert.ok(guide.includes(prerelease), 'first publication must explicitly exclude Latest');
  assert.ok(guide.includes(smoke), 'smoke evidence must follow prerelease publication');
  assert.ok(guide.includes(promotion), 'Latest must require a separate promotion command');
  assert.ok(guide.indexOf(prerelease) < guide.indexOf(smoke));
  assert.ok(guide.indexOf(smoke) < guide.indexOf(promotion));
  assert.match(guide, /owner[^\n]*sign-off/i);
  assert.match(guide, /Missing, failed or stale evidence blocks promotion/);
  assert.match(guide, /Changed artifact bytes require\s+new artifact\s+verification and new smoke checks/);
  assert.match(guide, /existing packaged journey runner supports macOS only/);
  assert.match(guide, /Windows[^\n]*manual or instrumented[^\n]*evidence/);
  assert.doesNotMatch(guide, /5\. Publish the draft\.|Smoke-test the draft's installers first\./);
});

test('the release evidence template records every target and owner check for the exact candidate', () => {
  const guide = readFileSync(releaseGuideUrl, 'utf8');
  const templateUrl = new URL('../../../apps/desktop/RELEASE-EVIDENCE.md', import.meta.url);
  assert.match(guide, /\[release evidence template\]\(RELEASE-EVIDENCE\.md\)/);
  const template = readFileSync(templateUrl, 'utf8');
  for (const label of [
    'Candidate tag', 'Source commit', 'Root lockfile SHA-256', 'Build run URL',
    'Previous Latest tag', 'Published prerelease URL', 'Asset SHA-256',
    'macOS arm64', 'macOS x64', 'Windows x64', 'Store package',
    'Published Jini install', 'Extracted notices', 'Two-site journey', 'Five-site journey',
    'Fresh site', 'Chat in both sites', 'Toolbar', 'Restart click-through',
    'Owner sign-off', 'Promotion result',
  ]) assert.ok(template.includes(label), `evidence must record ${label}`);
  assert.match(template, /PENDING/);
  assert.match(template, /Missing, failed or stale evidence blocks promotion/);
  assert.match(template, /Changed artifact bytes require\s+new artifact\s+verification and new smoke checks/);
  assert.doesNotMatch(template, /\/(?:Users|home)\/[^/\s]+\//, 'the evidence form must be portable');
});

// 2026-11-13: a bare `npx vite build` in apps/site-chat runs only the main config and ships no
// site-assistant-loader.js or vanilla bundle, so packaged sites showed no chat bubble.
test('every site-chat build in the release workflow runs the full npm build (all three vite configs)', () => {
  const lines = Object.values(workflow.jobs).flatMap((job) => job.steps ?? [])
    .flatMap((step) => String(step.run ?? '').split('\n'))
    .filter((line) => line.includes('apps/site-chat'));
  assert.ok(lines.length >= 3, 'expected the gate, matrix and Windows builds to build site-chat');
  for (const line of lines) assert.match(line, /\(cd apps\/site-chat && npm ci && npm run build\)/, line);
});

// 2026-11-29: build_only proves a candidate (all rows signed and verified, manifests merged,
// checksums checked) from any branch without creating a release, draft or tag.
test('build_only runs every job and check but skips only the draft-release step', () => {
  const input = workflow.on.workflow_dispatch.inputs.build_only;
  assert.equal(input.type, 'boolean');
  assert.equal(input.default, false, 'a manual release must still draft by default');
  for (const job of Object.values(workflow.jobs)) assert.doesNotMatch(String(job.if ?? ''), /build_only/, 'no job may be skipped by build_only');
  const steps = workflow.jobs.release.steps;
  const draft = steps.find((step) => step.name === 'Draft release');
  assert.ok(draft, 'the draft-release step must exist');
  assert.equal(draft.if, '${{ !inputs.build_only }}');
  const mutating = steps.filter((step) => /gh release|gh api|git tag|git push/.test(String(step.run ?? '')));
  assert.deepEqual(mutating.map((step) => step.name), ['Draft release'], 'only the gated draft step may touch releases or tags');
  const checks = steps.filter((step) => /merge-latest-mac|sha256sum -c/.test(String(step.run ?? '')));
  assert.equal(checks.length, 2, 'the manifest merge and checksum checks run in build_only too');
  for (const step of checks) assert.equal(step.if, undefined);
});

test('no release job installs apps/desktop on its own: it is a root workspace with one lockfile', () => {
  const runs = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []).map((step) => String(step.run ?? '')).join('\n');
  assert.doesNotMatch(runs, /--prefix apps\/desktop/);
  assert.doesNotMatch(runs, /npx electron-builder/);
  const setups = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []).map((step) => String(step.with?.['cache-dependency-path'] ?? ''));
  for (const paths of setups) assert.doesNotMatch(paths, /apps\/desktop\/package-lock/);
});
