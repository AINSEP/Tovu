// This file is read as preload text by mutation-lanes-gaps.unit.test.ts, never executed as a test.
const { EventEmitter } = await import('node:events');
const os = await import('node:os');
const out = '/fixture/mutation/out', target = '/fixture/mutation/targets.md', home = '/fixture/home';
const source = 'apps/website/src/fixture.ts', testPath = 'apps/website/src/__tests__/fixture.test.ts';
const laneRepo = path.join(out, 'lanes/lane-0/repo');
const columns = 'row\tfile\tmutants\tkilled\tsurvived\tinconclusive\tnoop\tsecs\tnote\ttests\tlane\tsha\n';
const files = new Map([[target, scenario.targets ?? `| 1 | T1 | \`${source}\` | \`${testPath}\` |`]]);
const dirs = new Set(), links = new Map(), createdLinks = new Map(), fds = new Map(), children = new Map();
const commands = [], removed = [], kills = [], copied = [];
let nextFd = 10, nextPid = 20000, sweeps = 0, loadReads = 0, laneReads = 0, stopReads = 0;
if (scenario.prior) files.set(path.join(out, 'results.tsv'), columns + scenario.prior);
if (scenario.priorEmpty) files.set(path.join(out, 'results.tsv'), '');
if (scenario.done) files.set('/fixture/mutation/done.tsv', scenario.done);
if (scenario.stale) dirs.add(path.join(out, 'lanes/lane-9/repo'));
if (scenario.setupStop === 'stale-copy') dirs.add(laneRepo);
if (scenario.homeNames) files.set(path.join(home, 'Library/Application Support/Tovu/sites.json'), JSON.stringify({ entries: [{ name: 'Zulu' }, {}] }));
const tracked = scenario.tracked ?? [];
for (const entry of scenario.imports ?? []) files.set(path.join(repo, entry.test), entry.text);
files.set(path.join(repo, source), 'if (!allowed) return;');
dirs.add(path.join(repo, 'packages/contracts/dist'));
dirs.add(path.join(repo, 'apps/admin/node_modules'));

function laneControl(_required, _options = {}) {
  laneReads++;
  if (scenario.control === 'invalid') return 'bad';
  if (scenario.control === 'unsafe') return '9007199254740992';
  if (scenario.control === 'pause' && laneReads > 1 && laneReads < 4) return '0';
  return undefined;
}

function memoryRead(file, ...args) {
  if (file === path.join(out, 'STOP') && scenario.escalate && ++stopReads > 1) return 'now\n';
  if (scenario.readError && file === path.join(repo, testPath)) throw Object.assign(new Error('fixture test unreadable'), { code: 'EACCES' });
  if (file === path.join(out, 'lanes.target')) {
    const controlled = laneControl({});
    if (controlled !== undefined) return controlled;
  }
  if (files.has(file)) return files.get(file);
  return original.readFileSync(file, ...args);
}

function homeListing(_required, _options = {}) {
  if (scenario.homeError && sweeps) throw Object.assign(new Error('fixture home unreadable'), { code: 'EACCES' });
  if (scenario.homeMissing) throw Object.assign(new Error('fixture missing directory'), { code: 'ENOENT' });
  return scenario.homeChange && sweeps ? ['.hidden', 'new-site'] : ['.hidden'];
}

function memoryList(file, ...args) {
  if (file === path.join(repo, 'packages')) return ['contracts'];
  if (file === path.join(repo, 'node_modules')) return ['@tovu', '.bin', 'dependency'];
  if (file === path.join(repo, 'node_modules/@tovu')) return ['contracts'];
  if (file === path.join(out, 'lanes')) return scenario.stale ? ['lane-9', 'README'] : [];
  if (file.startsWith(home)) return homeListing({});
  return original.readdirSync(file, ...args);
}

function memoryStat(file, ...args) {
  if (scenario.statError && file === path.join(repo, source.replace('.ts', '.js'))) {
    throw Object.assign(new Error('fixture source stat failed'), { code: scenario.statError });
  }
  if (files.has(file)) return { size: files.get(file).length, isFile: () => true };
  if (dirs.has(file)) return { size: 0, isFile: () => false };
  return original.statSync(file, ...args);
}

function memoryRemove(file) {
  assert.equal(file.startsWith(out + '/'), true, 'refuse writes outside disposable output');
  removed.push(file);
  for (const name of files.keys()) if (name === file || name.startsWith(file + '/')) files.delete(name);
  for (const name of dirs) if (name === file || name.startsWith(file + '/')) dirs.delete(name);
  for (const name of links.keys()) if (name === file || name.startsWith(file + '/')) links.delete(name);
}

const original = { ...fs };
Object.assign(fs, {
  readFileSync: memoryRead, readdirSync: memoryList, statSync: memoryStat,
  existsSync: file => {
    if (file === path.join(repo, 'apps/site-chat/dist')) return false;
    if (['desktop', 'site-chat'].some(app => file === path.join(repo, 'apps', app, 'node_modules'))) return false;
    return files.has(file) || dirs.has(file) || links.has(file) || (!String(file).startsWith('/fixture/') && original.existsSync(file));
  },
  mkdirSync: file => { assert.equal(file.startsWith(out + '/'), true); dirs.add(file); },
  writeFileSync: (file, value) => { assert.equal(file.startsWith(out + '/'), true); files.set(file, String(value)); },
  appendFileSync: (file, value) => { assert.equal(file.startsWith(out + '/'), true); files.set(file, (files.get(file) ?? '') + value); },
  rmSync: memoryRemove,
  openSync: (file, mode) => { assert.equal(mode, 'w'); const fd = nextFd++; fds.set(fd, file); files.set(file, ''); return fd; },
  closeSync: fd => assert.equal(fds.has(fd), true),
  lstatSync: file => ({ isSymbolicLink: () => links.has(file) || (scenario.targetSymlink && file === path.join(laneRepo, source)) || (scenario.staleLink && file.endsWith('lane-9/repo')) }),
  readlinkSync: file => { assert.equal(file, path.join(repo, 'node_modules/@tovu/contracts')); return scenario.absoluteLink ? '/real/contracts' : '../../packages/contracts'; },
  symlinkSync: (from, to) => { assert.equal(to.startsWith(out + '/'), true); assert.equal(links.has(to), false); links.set(to, from); createdLinks.set(to, from); },
  cpSync: (from, to, options) => { assert.deepEqual(options, { recursive: true }); copied.push([from, to]); dirs.add(to); },
  statfsSync: (file, options) => { assert.equal(file, out); assert.deepEqual(options, { bigint: true }); return { bavail: scenario.lowDisk ? 19n : 20n, bsize: 1024n ** 3n }; },
});
mock.module('node:os', { defaultExport: { ...os.default }, namedExports: { ...Object.fromEntries(Object.entries(os).filter(([name]) => name !== 'default' && name !== 'module.exports')), homedir: () => home,
  loadavg: () => [scenario.highLoad && ++loadReads <= 2 ? 15 : 0, 0, 0] } });

function gitReply({ args }, _options = {}) {
  if (args[0] === 'ls-files') {
    assert.deepEqual(args, ['ls-files', '-z', '*.test.ts', '*.test.tsx', '*.test.mjs']);
    return { stdout: tracked.join('\0') + '\0', code: 0 };
  }
  if (args[0] === 'rev-parse') { assert.deepEqual(args, ['rev-parse', 'HEAD']); return { stdout: 'fixture-sha\n', code: 0 }; }
  if (args[0] === 'archive') {
    assert.deepEqual(args, ['archive', '--format=tar', '-o', path.join(out, 'lanes/lane-0/copy.tar'), 'fixture-sha']);
    if (scenario.archiveFailure === 'signal') return { stdout: '', code: null, signal: 'SIGKILL' };
    if (scenario.archiveFailure === 'code') return { stdout: '', code: 2 };
    return { stdout: '', code: scenario.archiveFailure ? 2 : 0, stderr: scenario.archiveFailure ? 'fixture archive refused' : '' };
  }
  assert.equal(args[0], 'show');
  assert.equal(args[1].startsWith('fixture-sha:apps/website/src/'), true);
  return { stdout: 'if (!allowed) return;', code: scenario.missing ? 128 : 0 };
}

function configureSweepControls(_required, _options = {}) {
  if (scenario.homeChange) files.set(path.join(home, 'Library/Application Support/Tovu/sites.json'), JSON.stringify({ entries: [{ name: 'new-site' }] }));
  if (scenario.stop) files.set(path.join(out, 'STOP'), scenario.stop === 'now' ? 'now\n' : 'drain\n');
  if (scenario.emergency === 'uncaught') nativeTimeout(() => { throw new Error('fixture callback failed'); }, 0);
  if (scenario.emergency === 'rejection') nativeTimeout(() => { void Promise.reject('fixture rejected string'); }, 0);
  if (scenario.emergency === 'rejection-error') nativeTimeout(() => { void Promise.reject(new Error('fixture rejected Error')); }, 0);
  if (scenario.signal) nativeTimeout(() => process.kill(process.pid, scenario.signal), 0);
}

function sweepReply({ args, options, child }, _options = {}) {
  sweeps++;
  if (scenario.spawnError) delete child.pid;
  assert.equal(options.cwd, laneRepo);
  assert.equal(options.env.TOVU_ADMIN_PASSWORD, undefined);
  assert.equal(options.env.TSX_TSCONFIG_PATH, 'apps/site-chat/tsconfig.json');
  assert.equal(options.env.GIT_CEILING_DIRECTORIES, path.join(out, 'lanes'));
  assert.equal(args[0], path.join(repo, 'development/scripts/mutation-sweep.mjs'));
  assert.equal(args.includes('--priority'), true); assert.equal(args.includes('--json'), true);
  assert.equal(args.includes('--limit=15'), true); assert.equal(args.includes('--timeout=180'), true);
  assert.equal(args.includes('--preload=./apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.ts'), Boolean(scenario.preload));
  const progress = args.find(arg => arg.startsWith('--progress=')).slice('--progress='.length);
  files.set(progress, scenario.progress ?? '');
  configureSweepControls({});
  if (scenario.hold) return null;
  const results = scenario.results ?? [
    { line: 1, op: 'guard-never-fires', before: 'if (!allowed) return;', verdict: 'SURVIVED' },
    { line: 2, op: 'drop-default', before: null, verdict: 'INCONCLUSIVE' },
    { line: 3, op: 'guard', before: 'guard', verdict: 'killed' },
    { line: 4, op: 'noop', before: '', verdict: 'no-op' },
  ];
  files.set(fds.get(options.stdio[1]), scenario.stdout ?? JSON.stringify({ file: args[1], results }, null, 2));
  return { stdout: '', code: scenario.sweepSignal ? null : scenario.baselineRed ? 4 : 0, signal: scenario.sweepSignal,
    error: scenario.spawnError ? new Error('fixture spawn failed') : null };
}

function finishChild({ child, reply }, _options = {}) {
  if (reply === null) return;
  queueMicrotask(() => {
    child.stdout?.emit('data', reply.stdout ?? '');
    child.stderr?.emit('data', reply.stderr ?? '');
    if (reply.error) child.emit('error', reply.error);
    child.emit('close', reply.code, reply.signal ?? null);
  });
}

function setupMustWait({ command, args }, _options = {}) {
  return (scenario.setupStop === 'stale-copy' && command === 'chmod') ||
    (scenario.setupStop === 'archive' && command === 'git' && args[0] === 'archive');
}

cp.spawn = (command, args, options) => {
  assert.equal(options.detached, true);
  commands.push({ command, args, cwd: options.cwd });
  const stream = (_required, _options = {}) => Object.assign(new EventEmitter(), { setEncoding: encoding => assert.equal(encoding, 'utf8') });
  const child = Object.assign(new EventEmitter(), { pid: nextPid++,
    stdout: typeof options.stdio[1] === 'number' ? null : stream({}),
    stderr: typeof options.stdio[2] === 'number' ? null : stream({}) });
  children.set(child.pid, child);
  let reply;
  if (command === 'git') reply = gitReply({ args });
  else if (command === process.execPath) reply = sweepReply({ args, options, child });
  else if (command === 'tar') {
    assert.deepEqual(args, ['-xf', path.join(out, 'lanes/lane-0/copy.tar'), '-C', laneRepo]);
    files.set(path.join(laneRepo, source), 'committed source');
    if (scenario.preload) files.set(path.join(laneRepo, 'apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.ts'), '');
    reply = { stdout: '', code: 0 };
  } else {
    assert.equal(command, 'chmod'); assert.deepEqual(args.slice(0, 2), ['-R', 'u+w']);
    reply = { stdout: '', code: scenario.cleanupError ? 2 : 0, stderr: scenario.cleanupError ? 'fixture cleanup refused' : '' };
  }
  if (setupMustWait({ command, args })) {
    process.once('SIGTERM', () => finishChild({ child, reply: { stdout: '', code: 0 } }));
    nativeTimeout(() => process.kill(process.pid, 'SIGTERM'), 0);
    reply = null;
  }
  finishChild({ child, reply });
  return child;
};

const nativeKill = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (pid > 0) { assert.equal(pid, process.pid); return nativeKill(pid, signal); }
  assert.equal(children.has(-pid), true); assert.equal(signal, 'SIGKILL'); kills.push(pid);
  const child = children.get(-pid);
  if (scenario.hold) queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
  if (scenario.killError || (scenario.killErrorDuringSweep && sweeps)) throw Object.assign(new Error('fixture group signal failed'), { code: scenario.killError ?? 'EACCES' });
  return true;
};
const nativeTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => nativeTimeout(callback,
  ms === 1000 || ms === 30000 || ms === 60000 || (scenario.timeout && ms === 2700000) ? 0 : ms, ...args);
process.on('exit', () => console.log('FIXTURE-STATE ' + JSON.stringify({ files: Object.fromEntries(files),
  commands, removed, kills, links: Object.fromEntries(createdLinks), activeLinks: Object.fromEntries(links), copied, sweeps })));
