import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../check-no-linked-jini.mjs', import.meta.url));
for (const kind of ['file', 'linked', 'registry'] as const) test(`release guard ${kind === 'registry' ? 'accepts' : 'rejects'} ${kind} dependencies`, () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'front-release-'));
  try {
    writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ dependencies: { '@jini-ai/chat': kind === 'file' ? 'file:../chat' : '^0.5.7' } }));
    const scope = path.join(directory, 'node_modules', '@jini-ai');
    mkdirSync(scope, { recursive: true });
    if (kind === 'linked') symlinkSync(directory, path.join(scope, 'chat'));
    else mkdirSync(path.join(scope, 'chat'));
    const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, kind === 'registry' ? 0 : 1);
    if (kind === 'file') assert.match(result.stderr, /file: dependencies cannot ship/);
    if (kind === 'linked') assert.match(result.stderr, /npm-linked/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

for (const manifest of [undefined, '{broken-json']) test(`release guard ignores an unreadable manifest (${String(manifest)})`, () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'front-release-no-manifest-'));
  try {
    if (manifest !== undefined) writeFileSync(path.join(directory, 'package.json'), manifest);
    const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

for (const field of ['optionalDependencies', 'peerDependencies', 'devDependencies']) {
  test(`release guard rejects a local Jini spec in ${field}`, () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'front-release-manifest-scope-'));
    try {
      writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ [field]: { '@jini-ai/chat': 'file:../chat' } }));
      const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /file: dependencies cannot ship/);
      assert.match(result.stderr, /  - @jini-ai\/chat\n/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

test('release guard permits an unrelated local dependency outside the Jini scope', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'front-release-unscoped-'));
  try {
    writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ dependencies: { 'local-fixture': 'file:../fixture' } }));
    const result = spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
