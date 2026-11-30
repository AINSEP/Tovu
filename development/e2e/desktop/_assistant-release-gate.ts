/** Shared packaged/source journey: real sites and daemon, scripted CLI, no model service. */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { listProcessSnapshots, waitForProcessExit } from '@jini-ai/platform';
import { collectProcessTreePids } from '@jini-ai/core/contracts/runtime';
import { closeDesktop, launchDesktop, makeSite, openSiteTab, removeScratchTree, scratchDir, siteContentDb, startSite,
  retryTransientEvaluate, siteCard, portAnswers, type DesktopLaunch } from './_fixtures.js';
import { fiveSitesExecuting, siteRestartIsolated, type SiteExecutionSample } from './_shared-daemon-evidence.js';
import { daemonCrashRecovered, type DaemonRecoveryPhase } from './_daemon-recovery-evidence.js';
import type { InstanceExecution } from './_instance-ownership-evidence.js';

// Structural, not import('electron'): the root install (published-typecheck CI) has no electron package.
type GuestSession = { fetch(input: string, init?: RequestInit): Promise<Response> };
type GuestContents = { getType(): string; getURL(): string; session: GuestSession };
type SiteContext = { name: string; origin: string; session: GuestSession; runId?: string };
type ExecutionState = typeof globalThis & { __assistantGateSites?: SiteContext[] };
type Evidence = { childPid?: number; sessionId?: string; reason?: string; errorFrame?: unknown };
const NO_KEY_REASON = 'Release gate: no model key was provided. Supply a model key to generate a reply.';

/** One bounded, read-only query per fixture, at most two small rows; never changes the default ID. */
export function assertDefaultWorkspace({ dir }: { dir: string }, _optional = {}): void {
  const db = new Database(siteContentDb(dir), { readonly: true });
  try { expect(db.prepare('SELECT id FROM workspaces LIMIT 2').all()).toEqual([{ id: 'workspace-local' }]); }
  finally { db.close(); }
}

/** Install one tiny executable in scratch HOME/PATH; the shipping runtime resolves it normally. */
export function fakeCliEnvironment({ root }: { root: string }, _optional = {}): Record<string, string> {
  const home = path.join(root, 'home');
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(home, 'Documents'));
  const script = fs.readFileSync(new URL('./fixtures/no-key-claude.cjs', import.meta.url), 'utf8');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  return { HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
}

/** Retain each authenticated guest network context before the one-view cap evicts it.
 * Reused from shared-agent-daemon.desktop.ts; no server port is fixed by the journey.
 */
async function openSites({ launch, names }: { launch: DesktopLaunch; names: readonly string[] }, _optional = {}): Promise<void> {
  for (const name of names) {
    await startSite(launch.win, name);
    await openSiteTab(launch.app, launch.win, name);
    const source = await launch.win.locator('webview').getAttribute('src');
    expect(source).toBeTruthy();
    const origin = new URL(source!).origin;
    await expect.poll(() => retryTransientEvaluate(() => launch.app.evaluate(({ webContents }, expected) =>
      webContents.getAllWebContents().some((contents: GuestContents) => contents.getType() === 'webview' && contents.getURL().startsWith(`${expected}/`)), origin))).toBe(true);
    // Key by fixture name: restarting a site can change its origin, and the old session is stale.
    await retryTransientEvaluate(() => launch.app.evaluate(({ webContents }, expected) => {
      const guest = webContents.getAllWebContents().find((contents: GuestContents) => contents.getType() === 'webview' && contents.getURL().startsWith(`${expected.origin}/`));
      if (!guest) throw new Error('The selected site has no authenticated guest. Inspect the desktop trace.');
      const state = globalThis as ExecutionState;
      state.__assistantGateSites ??= [];
      const guestOrigin = new URL(guest.getURL()).origin;
      const context = { name: expected.name, origin: guestOrigin, session: guest.session };
      const index = state.__assistantGateSites.findIndex(site => site.name === expected.name);
      if (index < 0) state.__assistantGateSites.push(context);
      else state.__assistantGateSites[index] = context;
    }, { origin, name }));
    await launch.win.getByRole('tablist', { name: 'Open websites' }).getByRole('tab', { name: 'All', exact: true }).click();
  }
}

/** One authenticated activation, chat creation and run acceptance per site; each has a 90s deadline. */
export async function acceptRuns({ app, count, names }: { app: ElectronApplication; count: number; names?: readonly string[] }, _optional = {}) {
  const accepted = await app.evaluate(async (_electron, selected) => Promise.all(((globalThis as ExecutionState).__assistantGateSites ?? []).filter(site => !selected || selected.includes(site.name)).map(async site => {
    const activation = await site.session.fetch(`${site.origin}/api/frontend-sessions/activate`, {
      method: 'POST', credentials: 'include', signal: AbortSignal.timeout(90_000) });
    const ready = activation.status;
    await activation.body?.cancel();
    // Use staff chat's durable acceptance path: catalog admission must never trust an unbound run.
    const chatResponse = await site.session.fetch(`${site.origin}/api/assistant/chats`, { method: 'POST', credentials: 'include',
      signal: AbortSignal.timeout(90_000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ firstMessage: 'Release scope check.' }) });
    const chat = await chatResponse.json() as { conversation?: { id: string } };
    if (chatResponse.status !== 201 || !chat.conversation?.id) throw new Error(`Chat creation returned HTTP ${chatResponse.status}. Inspect the desktop trace.`);
    const conversationId = chat.conversation.id;
    const assistantMessageId = crypto.randomUUID();
    const response = await site.session.fetch(`${site.origin}/api/runs`, { method: 'POST', credentials: 'include',
      signal: AbortSignal.timeout(90_000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude', contextRef: JSON.stringify({ prompt: 'Release scope check.', conversationId, assistantMessageId }) }) });
    const body = await response.json() as { run?: { id: string } };
    site.runId = body.run?.id;
    return { origin: site.origin, ready, status: response.status, runId: site.runId };
  })), names);
  expect(accepted).toHaveLength(count);
  expect(new Set(accepted.map(row => row.origin)).size).toBe(count);
  for (const row of accepted) {
    expect(row.ready, JSON.stringify(row)).toBeGreaterThanOrEqual(200);
    expect(row.ready, JSON.stringify(row)).toBeLessThan(300);
    expect(row.status, JSON.stringify(row)).toBe(201);
    expect(row.runId).toBeTruthy();
  }
  return accepted;
}

type Frame = { kind?: string; payload?: { type?: string; childPid?: number; sessionId?: string; message?: string; error?: { code?: string } } };

/** Read one SSE subscription per run (90s / 256 KiB cap). Parsing stays in the packaged main
 * process: it cannot dynamic-import the checkout's harness helpers. No run/history polling.
 */


export async function executionEvidence({ app, names }: { app: ElectronApplication; names?: readonly string[] }, _optional = {}): Promise<Evidence[]> {
  // Read-only (one SSE read per run), so it may retry a transient evaluate failure.
  return retryTransientEvaluate(() => app.evaluate(readExecutionEvidence, { names }));
}

async function readExecutionEvidence(_electron: unknown, { names }: { names?: readonly string[] }) {
    // These small helpers must travel inside evaluate: the packaged main process has no harness imports.
    function parseFrame(frame: string): Frame | undefined {
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      return data ? JSON.parse(data) as Frame : undefined;
    }
    function recordStatus(payload: NonNullable<Frame['payload']>, evidence: Evidence): void {
      if (payload.type !== 'status') return;
      if (typeof payload.childPid !== 'number') return;
      evidence.childPid = payload.childPid;
      if (payload.sessionId) evidence.sessionId = payload.sessionId;
    }
    function consumeFrame(frame: string, evidence: Evidence): void {
      const event = parseFrame(frame);
      if (!event?.payload) return;
      recordStatus(event.payload, evidence);
      // Preserve the daemon's actual failure without treating it as successful CLI evidence.
      if (event.kind === 'error') evidence.errorFrame = event;
      if (event.kind === 'error' && event.payload.error?.code === 'RELEASE_GATE_NO_MODEL_KEY') evidence.reason = event.payload.message;
      if (event.kind === 'end') throw new Error(`Run ended before CLI scope evidence: ${JSON.stringify(evidence)}`);
    }
    function complete(evidence: Evidence): boolean { return Boolean(evidence.childPid && evidence.sessionId && evidence.reason); }
    async function readSite(site: SiteContext): Promise<Evidence> {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 90_000);
      const evidence: Evidence = {};
      let pending = '';
      let bytes = 0;
      try {
        const response = await site.session.fetch(`${site.origin}/api/runs/${encodeURIComponent(site.runId!)}/events`, { signal: abort.signal, credentials: 'include' });
        if (!response.ok || !response.body) throw new Error(`Run events returned HTTP ${response.status}. Inspect the desktop trace.`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`Run ended before CLI scope evidence: ${JSON.stringify(evidence)}`);
          bytes += value.byteLength;
          if (bytes > 262_144) throw new Error('Run evidence exceeded 256 KiB. Inspect the desktop trace.');
          pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          const frames = pending.split('\n\n');
          pending = frames.pop()!;
          for (const frame of frames) {
            consumeFrame(frame, evidence);
            if (complete(evidence)) return evidence;
          }
        }
      } finally { clearTimeout(timer); abort.abort(); }
    }
    return Promise.all(((globalThis as ExecutionState).__assistantGateSites ?? []).filter(site => !names || names.includes(site.name)).map(readSite));
  }


/** One OS process-table read proves the children belong to the desktop's sole daemon. */
async function assertProcessOwnership({ launch, childPids }: { launch: DesktopLaunch; childPids: readonly number[] }, _optional = {}) {
  const mainPid = launch.app.process().pid;
  const snapshots = await listProcessSnapshots();
  const owned = collectProcessTreePids({ processes: snapshots, rootPids: [mainPid] });
  const daemons = snapshots.filter(row => owned.includes(row.pid) && /agent-daemon-server\.[jt]s/.test(row.command));
  expect(daemons, 'all sites must share one desktop-owned daemon').toHaveLength(1);
  expect(daemons[0]!.ppid).toBe(mainPid);
  const daemonChildren = new Set(collectProcessTreePids({ processes: snapshots, rootPids: [daemons[0]!.pid] }));
  expect(childPids.every(pid => daemonChildren.has(pid)), 'every CLI must belong to the shared daemon').toBe(true);
  return { owned, snapshots, daemonPid: daemons[0]!.pid };
}

function assertCliEvidence({ evidence, names }: { evidence: readonly Evidence[]; names: readonly string[] }, _optional = {}): void {
  expect(evidence).toHaveLength(names.length);
  for (const [index, row] of evidence.entries()) {
    expect(row.childPid).toBeGreaterThan(0);
    expect(row.sessionId, 'each accepted run must bind the correct site directory').toBe(`gate:${names[index]}:${row.childPid}`);
    expect(row.reason, 'scope errors or acceptance alone cannot satisfy the gate').toBe(NO_KEY_REASON);
  }
}

/** Read each selected run once. Names, not ports, preserve ordering after a server restart. */
async function executionSamples({ app, names, childPids }: {
  app: ElectronApplication; names: readonly string[]; childPids: readonly number[];
}, _optional = {}): Promise<SiteExecutionSample[]> {
  return retryTransientEvaluate(() => app.evaluate(async (_electron, input) => Promise.all(input.names.map(async (name, index) => {
    const site = (globalThis as ExecutionState).__assistantGateSites?.find(site => site.name === name);
    if (!site?.runId) throw new Error(`No accepted run for fixture ${name}. Inspect the desktop trace.`);
    const response = await site.session.fetch(`${site.origin}/api/runs/${encodeURIComponent(site.runId)}`, {
      credentials: 'include', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Run status returned HTTP ${response.status}. Inspect the desktop trace.`);
    const { run } = await response.json() as { run: { state: string } };
    return { origin: site.origin, runId: site.runId, state: run.state, childPid: input.childPids[index]! };
  })), { names, childPids }));
}

/** Use the real Stop/Start UI; retained run evidence detects disruption to the other site. */
async function checkRestartIsolation({ launch, names, childPids, daemonPid }: {
  launch: DesktopLaunch; names: readonly string[]; childPids: readonly number[]; daemonPid: number;
}, _optional = {}): Promise<void> {
  expect(names).toHaveLength(2);
  const before = await executionSamples({ app: launch.app, names, childPids });
  const card = siteCard(launch.win, names[0]!);
  await card.getByRole('button', { name: `Stop ${names[0]}`, exact: true }).click();
  await expect(card.locator('.jini-site-card__status')).toHaveText('Stopped', { timeout: 60_000 });
  expect(await waitForProcessExit(childPids[0]!, 30_000), 'the stopped site must reap its CLI child').toBe(true);
  await expect.poll(() => portAnswers(Number(new URL(before[0]!.origin).port)), { timeout: 30_000 }).toBe(false);
  const stopped = await executionSamples({ app: launch.app, names: names.slice(1), childPids: childPids.slice(1) });
  const stoppedOwnership = await assertProcessOwnership({ launch, childPids: childPids.slice(1) });

  await openSites({ launch, names: names.slice(0, 1) });
  await acceptRuns({ app: launch.app, count: 1, names: names.slice(0, 1) });
  const evidence = await executionEvidence({ app: launch.app, names: names.slice(0, 1) });
  assertCliEvidence({ evidence, names: names.slice(0, 1) });
  const replacementPids = [evidence[0]!.childPid!, childPids[1]!];
  const restarted = await executionSamples({ app: launch.app, names, childPids: replacementPids });
  const restartedOwnership = await assertProcessOwnership({ launch, childPids: replacementPids });
  const proof = { before, stopped, restarted, stoppedProcesses: stoppedOwnership.snapshots,
    restartedProcesses: restartedOwnership.snapshots, daemonPids: [daemonPid, stoppedOwnership.daemonPid, restartedOwnership.daemonPid] };
  // Preserve bounded evidence without process commands (which may contain private local paths).
  await test.info().attach('two-site-restart-evidence', { contentType: 'application/json', body: JSON.stringify({
    before, stopped, restarted, daemonPids: proof.daemonPids,
    stoppedPids: proof.stoppedProcesses.filter(process => childPids.includes(process.pid)).map(process => process.pid),
    restartedPids: proof.restartedProcesses.filter(process => [...childPids, ...replacementPids].includes(process.pid)).map(process => process.pid),
  }) });
  expect(siteRestartIsolated(proof), 'stop/restart must replace only that site’s run and retain the other run and shared daemon').toBe(true);
}

/** Site servers are direct desktop children in both source and packaged CLI launch plans. */
function siteServerPids({ processes, desktopPid }: {
  processes: readonly { pid: number; ppid: number; command: string }[]; desktopPid: number;
}, _optional = {}): number[] {
  return processes.filter(row => row.ppid === desktopPid && /[\\/]cli[\\/]main\.[jt]s\b.*\bserve\b/.test(row.command)).map(row => row.pid);
}

/** Start a real site's assistant using the same default-ID/no-key proof as the release gate. */
export async function startAssistantInstance({ launch, name }: { launch: DesktopLaunch; name: string }, _optional = {}): Promise<InstanceExecution> {
  await openSites({ launch, names: [name] });
  await acceptRuns({ app: launch.app, count: 1, names: [name] });
  const evidence = await executionEvidence({ app: launch.app, names: [name] });
  assertCliEvidence({ evidence, names: [name] });
  return assistantInstanceSample({ launch, name, childPid: evidence[0]!.childPid! });
}

/** Re-read the original run; creating a fresh run here would hide survivor disruption. */
export async function assistantInstanceSample({ launch, name, childPid }: {
  launch: DesktopLaunch; name: string; childPid: number;
}, _optional = {}): Promise<InstanceExecution> {
  const samples = await executionSamples({ app: launch.app, names: [name], childPids: [childPid] });
  expect(samples).toHaveLength(1);
  const ownership = await assertProcessOwnership({ launch, childPids: [childPid] });
  const desktopPid = launch.app.process().pid;
  const servers = siteServerPids({ processes: ownership.snapshots, desktopPid });
  expect(servers, 'one site server belongs to this desktop instance').toHaveLength(1);
  return { desktopPid, daemonPid: ownership.daemonPid, serverPid: servers[0]!, sample: samples[0]! };
}

async function recoveryPhase({ launch, names, childPids }: {
  launch: DesktopLaunch; names: readonly string[]; childPids: readonly number[];
}, _optional = {}): Promise<DaemonRecoveryPhase> {
  const samples = await executionSamples({ app: launch.app, names, childPids });
  const ownership = await assertProcessOwnership({ launch, childPids });
  const desktopPid = launch.app.process().pid;
  const serverPids = siteServerPids({ processes: ownership.snapshots, desktopPid });
  expect(serverPids, 'capture both site servers before injecting or validating daemon failure').toHaveLength(2);
  return { desktopPid, serverPids, daemonPid: ownership.daemonPid, samples,
    processes: ownership.snapshots.map(({ pid, ppid }) => ({ pid, ppid })) };
}

/** Observe automatic respawn before activation can trigger demand-driven recovery. */
async function automaticReplacement({ desktopPid, oldPid }: { desktopPid: number; oldPid: number }, _optional = {}): Promise<number> {
  let replacementPid = 0;
  await expect.poll(async () => {
    const snapshots = await listProcessSnapshots();
    const owned = collectProcessTreePids({ processes: snapshots, rootPids: [desktopPid] });
    const daemons = snapshots.filter(row => owned.includes(row.pid) && /agent-daemon-server\.[jt]s/.test(row.command));
    replacementPid = daemons.length === 1 ? daemons[0]!.pid : 0;
    return replacementPid > 0 && replacementPid !== oldPid && daemons[0]!.ppid === desktopPid;
  }, { timeout: 60_000, message: 'the desktop must automatically replace its crashed shared daemon before new assistant demand' }).toBe(true);
  return replacementPid;
}

/** Attach only this journey's process relationships, including retired PIDs if they leaked. */
async function attachRecoveryPhase({ name, phase, retiredPids = [] }: {
  name: string; phase: DaemonRecoveryPhase; retiredPids?: readonly number[];
}, _optional = {}): Promise<void> {
  const relevant = collectProcessTreePids({ processes: phase.processes.map(row => ({ ...row, command: '' })), rootPids: [phase.desktopPid] });
  const selected = new Set([...relevant, ...retiredPids]);
  await test.info().attach(name, { contentType: 'application/json',
    body: JSON.stringify({ ...phase, processes: phase.processes.filter(row => selected.has(row.pid)) }) });
}

/** Kill only the verified daemon, then prove both scopes recover without cycling site servers. */
async function checkDaemonCrashRecovery({ launch, names, childPids }: {
  launch: DesktopLaunch; names: readonly string[]; childPids: readonly number[];
}, _optional = {}): Promise<void> {
  const before = await recoveryPhase({ launch, names, childPids });
  await attachRecoveryPhase({ name: 'two-site-daemon-crash-before', phase: before });
  // Recheck ownership immediately before the signal: never target a registry's stale PID.
  expect((await assertProcessOwnership({ launch, childPids })).daemonPid).toBe(before.daemonPid);
  process.kill(before.daemonPid, 'SIGKILL');
  expect(await waitForProcessExit(before.daemonPid, 30_000), 'the injected daemon crash must complete').toBe(true);
  const replacementPid = await automaticReplacement({ desktopPid: before.desktopPid, oldPid: before.daemonPid });
  const retiredChildren = await Promise.all(childPids.map(pid => waitForProcessExit(pid, 30_000)));
  expect(retiredChildren.every(Boolean), 'crashing the daemon must not leave its old CLI children alive').toBe(true);
  for (const sample of before.samples) expect(await portAnswers(Number(new URL(sample.origin).port)), 'both site listeners must survive daemon loss').toBe(true);
  await acceptRuns({ app: launch.app, count: names.length, names });
  const evidence = await executionEvidence({ app: launch.app, names });
  assertCliEvidence({ evidence, names });
  const after = await recoveryPhase({ launch, names, childPids: evidence.map(row => row.childPid!) });
  await attachRecoveryPhase({ name: 'two-site-daemon-crash-recovered', phase: after, retiredPids: [before.daemonPid, ...childPids] });
  expect(after.daemonPid, 'fresh demand must use the automatically spawned replacement').toBe(replacementPid);
  expect(daemonCrashRecovered({ before, after }), 'both sites need fresh executions under one new daemon, with unchanged servers and no retired processes').toBe(true);
}

async function checkFiveSites({ launch, accepted, childPids, snapshots }: {
  launch: DesktopLaunch; accepted: readonly { origin: string; runId?: string }[]; childPids: readonly number[];
  snapshots: readonly { pid: number }[];
}, _optional = {}): Promise<void> {
  // One status read per site, after CLI evidence; acceptance's synthetic running state is insufficient.
  const states = await retryTransientEvaluate(() => launch.app.evaluate(async () => Promise.all(((globalThis as ExecutionState).__assistantGateSites ?? []).map(async site => {
    const response = await site.session.fetch(`${site.origin}/api/runs/${encodeURIComponent(site.runId!)}`, { credentials: 'include', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Run status returned HTTP ${response.status}. Inspect the desktop trace.`);
    return (await response.json() as { run: { state: string } }).run.state;
  }))));
  expect(fiveSitesExecuting({ samples: accepted.map((row, index) => ({ origin: row.origin, runId: row.runId!, childPid: childPids[index]!, state: states[index]! })),
    processes: snapshots }, {})).toBe(true);
}

/** Exercise real default-ID sites, their bound scopes, and a CLI refusal unrelated to scope.
 * Construction/activation are bounded by the journey timeout; all resources belong to scratch.
 */
export async function checkAssistantSites({ names, exerciseRestart = false, exerciseDaemonCrash = false }: {
  names: readonly string[]; exerciseRestart?: boolean; exerciseDaemonCrash?: boolean;
}, _optional = {}): Promise<void> {
  if (exerciseRestart || exerciseDaemonCrash) expect(names).toHaveLength(2);
  expect(exerciseRestart && exerciseDaemonCrash, 'each journey must retain its own initial run evidence').toBe(false);
  const root = scratchDir('assistant-release-gate');
  const sites: string[] = [];
  for (const name of names) {
    const dir = await makeSite(root, name);
    assertDefaultWorkspace({ dir });
    sites.push(dir);
  }
  const launch = await launchDesktop({ trackedSites: sites, env: fakeCliEnvironment({ root }) });
  let owned: number[] = [];
  try {
    await openSites({ launch, names });
    const accepted = await acceptRuns({ app: launch.app, count: names.length });
    const evidence = await executionEvidence({ app: launch.app });
    assertCliEvidence({ evidence, names });
    const childPids = evidence.map(row => row.childPid!);
    expect(new Set(childPids).size).toBe(names.length);
    const processEvidence = await assertProcessOwnership({ launch, childPids });
    owned = processEvidence.owned;
    if (exerciseRestart) await checkRestartIsolation({ launch, names, childPids, daemonPid: processEvidence.daemonPid });
    if (exerciseDaemonCrash) await checkDaemonCrashRecovery({ launch, names, childPids });
    if (names.length === 5) await checkFiveSites({ launch, accepted, childPids, snapshots: processEvidence.snapshots });
  } finally {
    await launch.app.evaluate(() => { delete (globalThis as ExecutionState).__assistantGateSites; }).catch(() => {});
    // Include replacement children even when the lifecycle assertion fails midway through restart.
    try {
      owned = [...new Set([...owned, ...collectProcessTreePids({ processes: await listProcessSnapshots(), rootPids: [launch.app.process().pid] })])];
    } finally { await closeDesktop(launch); }
    const exited = await Promise.all(owned.map(pid => waitForProcessExit(pid, 30_000)));
    expect(exited.every(Boolean), 'all owned processes must exit before fixture deletion').toBe(true);
    removeScratchTree({ root }, {});
  }
}
