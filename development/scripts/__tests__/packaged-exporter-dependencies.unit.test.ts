/**
 * @file The packaged desktop app stages only declared runtime dependencies. The engine ships an
 * OTLP exporter file that imports OpenTelemetry packages its own manifest does not list, so this host must list them
 * or the release build's closure audit fails.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };

test('every package the OTLP exporter imports is a declared runtime dependency', () => {
  // The public `exporter` path is a self-contained bundle; this unbundled copy still ships beside it
  // and the closure audit walks every shipped file, so read it by location.
  const manifestPath = fileURLToPath(import.meta.resolve('@jini-ai/provider-plugins/observability-opentelemetry'));
  const exporter = path.resolve(path.dirname(manifestPath), '../../../dist/observability-opentelemetry/exporter.js');
  const imported = [...readFileSync(exporter, 'utf8').matchAll(/^import .* from '(@opentelemetry\/[^/']+)/gm)].map((match) => match[1]!);
  assert.ok(imported.length > 0, 'the exporter import scan found nothing; the engine layout changed');
  assert.deepEqual(imported.filter((name) => !(name in manifest.dependencies)), []);
});
