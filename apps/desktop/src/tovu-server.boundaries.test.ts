/** F9 (Stryker L15 tovu-server 86.3 %): the boot-token redaction must remove the WHOLE token line
 * (a one-char match would leak the rest), each CLI line regex is anchored per side, and the spawned
 * environment drops inherited relocation/render capabilities (site-scoped ones only with a site). */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCliEnv, parseBootLine, parseBootToken, parseCliErrorLine, redactBootToken } from './tovu-server.ts';

test('redactBootToken removes the entire token line (LF or CRLF, empty token too) and keeps the rest', () => {
  // Built at runtime so the repo's gitleaks scan never sees a secret-shaped literal in source.
  const secret = ['b00tT0ken', 'SECRET-1234567890'].join('');
  for (const [input, expected] of [
    [`tovu serve: bootToken=${secret}\nnext line`, 'next line'],
    [`before\ntovu serve: bootToken=${secret}\r\nafter`, 'before\nafter'],
    ['tovu serve: bootToken=\nafter', 'after'],
    [`tovu serve: bootToken=${secret}`, ''],
  ] as const) {
    const out = redactBootToken({ text: input });
    assert.equal(out, expected, JSON.stringify(input));
    assert.equal(out.includes('SECRET'), false);
  }
  // Main e86354fde moved the 2,000-char echo cap out of redactBootToken to its callers (MAX_ECHOED_OUTPUT_CHARS).
  assert.equal(redactBootToken({ text: 'x'.repeat(3000) }).length, 3000);
});

test('parseBootToken reads only a whole line: no prefix, no trailing text', () => {
  assert.equal(parseBootToken({ text: 'starting\ntovu serve: bootToken=abc123\nready' }), 'abc123');
  for (const text of ['xtovu serve: bootToken=abc', 'tovu serve: bootToken=abc extra', 'tovu serve: bootToken=', 'nothing']) assert.equal(parseBootToken({ text }), null, text);
});

test('parseBootLine reads only a whole boot line', () => {
  const line = 'tovu serve: dir=/sites/a b port=4100 schemaVersion=7 workspaceId=ws_1';
  assert.deepEqual(parseBootLine({ text: `log\n${line}\nmore` }), { dir: '/sites/a b', port: 4100, schemaVersion: 7, workspaceId: 'ws_1' });
  for (const text of [`> ${line}`, `${line} trailing`, 'tovu serve: dir=/a port=x schemaVersion=1 workspaceId=w']) assert.equal(parseBootLine({ text }), null, text);
});

test('parseCliErrorLine reads only a line that starts with "tovu: <code>: "', () => {
  assert.deepEqual(parseCliErrorLine({ text: 'noise\ntovu: SITE_LOCKED: another process holds it\n' }), { code: 'SITE_LOCKED', message: 'another process holds it' });
  for (const text of ['error tovu: CODE: msg', 'tovu:CODE: msg', 'tovu: CODE msg']) assert.equal(parseCliErrorLine({ text }), null, text);
});

test('buildCliEnv drops inherited relocation and render capabilities, and the site-scoped ones only with a site', () => {
  const base = { PATH: '/bin', TOVU_PLUGINS_DIR: '/p', TOVU_SKILLS_DIR: '/s', TOVU_AGENT_PLUGINS_DIR: '/a', JINI_DESKTOP_RENDER_URL: 'http://x', JINI_DESKTOP_RENDER_TOKEN: 'tok', TOVU_SITE_DIR: '/old', TOVU_AGENT_CWD: '/cwd',
    PORT: '1', TOVU_CONTENT_DB: '/db', TOVU_DB: '/db2', TOVU_ADMIN_PASSWORD: 'inherited-half' };
  const warnings: string[] = [];
  const withSite = buildCliEnv({ baseEnv: base, siteDir: '/sites/new' }, { warn: (m) => warnings.push(m) });
  const { TOVU_ADMIN_PASSWORD: password, ...rest } = withSite;
  assert.deepEqual(rest, { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', TOVU_DESKTOP_CLI_PARENT_PID: String(process.pid), TOVU_SITE_DIR: '/sites/new', TOVU_ADMIN_USER: 'admin' });
  assert.match(password!, /^[0-9a-f]{64}$/, 'a fresh pair: the inherited password half is never reused');
  assert.notEqual(buildCliEnv({ baseEnv: base, siteDir: '/sites/new' }, { warn: () => {} }).TOVU_ADMIN_PASSWORD, password);
  assert.equal(warnings.length, 1);
  // Main 3d0fa7d7f also drops inherited startup secrets (the admin password half) from every CLI env.
  assert.match(warnings[0]!, /dropped inherited TOVU_PLUGINS_DIR, TOVU_SKILLS_DIR, TOVU_AGENT_PLUGINS_DIR, JINI_DESKTOP_RENDER_URL, JINI_DESKTOP_RENDER_TOKEN, TOVU_SITE_DIR, TOVU_AGENT_CWD, TOVU_ADMIN_PASSWORD;/);
  const noSite = buildCliEnv({ baseEnv: base }, { warn: () => {} });
  assert.deepEqual([noSite.TOVU_SITE_DIR, noSite.TOVU_AGENT_CWD, noSite.JINI_DESKTOP_RENDER_TOKEN, noSite.ELECTRON_RUN_AS_NODE], ['/old', '/cwd', undefined, '1']);
  const quiet: string[] = [];
  buildCliEnv({ baseEnv: { PATH: '/bin' } }, { warn: (m) => quiet.push(m) });
  assert.deepEqual(quiet, []);
  assert.equal(base.TOVU_PLUGINS_DIR, '/p', 'the caller env is never mutated');
});

test('the desktop CLI exits before running a command if its original launcher is already gone', (t) => {
  const entry = fileURLToPath(new URL('../../website/src/cli/main.ts', import.meta.url));
  const env = buildCliEnv({ baseEnv: process.env }, { warn: () => {} });
  const run = (parent: number) => spawnSync(process.execPath, ['--import', 'tsx', entry, '--help'], {
    env: { ...env, TOVU_DESKTOP_CLI_PARENT_PID: String(parent) }, encoding: 'utf8', timeout: 45_000,
  });
  const started = performance.now();
  const orphan = run(process.ppid); // It is an ancestor, but it is not this child's direct parent.
  const elapsed = performance.now() - started;
  assert.ifError(orphan.error);
  assert.equal(orphan.status, 1, 'an orphaned desktop CLI must not run the requested command');
  assert.match(orphan.stderr, /Tovu Desktop closed/);
  assert.equal(orphan.stdout, '');
  assert.ok(elapsed < 15_000, `an orphan must exit before loading the CLI program (${Math.round(elapsed)} ms)`);
  t.diagnostic(`Orphan launcher check took ${Math.round(elapsed)} ms`);
  const owned = run(process.pid);
  assert.ifError(owned.error);
  assert.equal(owned.status, 0, owned.stderr);
  assert.match(owned.stdout, /Usage: tovu/);
});

test('a detached desktop CLI exits when its launcher IPC closes', async (t) => {
  const entry = fileURLToPath(new URL('../../website/src/cli/main.ts', import.meta.url));
  // Keep a real CLI subprocess busy without booting a site. Signal once the lifetime guard
  // installs the disconnect handler, so this tests disconnection during startup too.
  const lifetimeReady = `data:text/javascript,${encodeURIComponent(`
    const onListener = (event) => {
      if (event !== 'disconnect' || process.env.TOVU_DESKTOP_CLI_PARENT_PID !== undefined) return;
      process.removeListener('newListener', onListener);
      queueMicrotask(() => { setInterval(() => {}, 1000); process.send('ready'); });
    };
    process.on('newListener', onListener);
  `)}`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', lifetimeReady, entry, 'introspect'], {
    env: { ...buildCliEnv({ baseEnv: process.env }, { warn: () => {} }), TOVU_DESKTOP_CLI_PARENT_PID: String(process.pid) },
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const [ready] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(45_000) }),
    once(child, 'exit').then(([code]) => assert.fail(`desktop CLI exited with ${code} before its launcher disconnected`)),
  ]);
  assert.equal(ready, 'ready');
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(2_000) });
  child.disconnect();
  assert.deepEqual(await exited, [1, null]);
});
