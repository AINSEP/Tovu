import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('desktop checks the real archive after packaging without staging a second closure', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts.stage, 'node scripts/stage-payload.ts && node scripts/stage-website-shared.ts');
  assert.equal(manifest.scripts['check:staged-closure'], undefined);
  assert.ok(!manifest.scripts.package.includes('check:staged-closure'));
  assert.ok(!existsSync(new URL('../scripts/stage-desktop-closure.ts', import.meta.url)));
  const verification = readFileSync(new URL('../scripts/verify-package.ts', import.meta.url), 'utf8');
  assert.match(verification, /scripts\/verify-staged-closure\.ts/);
  assert.match(verification, /'--asar', verification\.asarPath/);
  assert.ok(manifest.scripts.package.indexOf('scripts/verify-package.ts') > manifest.scripts.package.indexOf('electron-builder'));
  const workflow = readFileSync(new URL('../../../.github/workflows/desktop-release.yml', import.meta.url), 'utf8');
  assert.ok(!workflow.includes('check:staged-closure'));
});

test('the packaged SQL worker and telemetry exporter have production dependencies', () => {
  const desktop = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const payload = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  // The engine starts a TypeScript worker through Node's loader when the worker entry ships as source.
  assert.ok(desktop.dependencies.tsx, 'desktop archive includes the SQL worker loader');
  assert.ok(payload.dependencies.tsx, 'server payload includes the SQL worker loader');
  // The exporter is selected at runtime, so its imports must ship even without a configured exporter.
  for (const dependency of ['api', 'otlp-transformer', 'resources', 'sdk-metrics', 'semantic-conventions']) {
    assert.ok(payload.dependencies[`@opentelemetry/${dependency}`], `server payload includes ${dependency}`);
  }
});
