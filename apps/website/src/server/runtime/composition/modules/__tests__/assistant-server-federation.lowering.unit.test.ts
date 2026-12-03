import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistantServerFederation } from '../assistant-server-federation.js';
import { notifyExternalMcpRosterChanged, resetExternalMcpRosterChangeListenersForTests } from '#src/assistant/external-mcp-roster-change';
import { resetAssistantDaemonSingletonForTests } from '#src/server/runtime/lifecycle/daemon-supervisor';

test('reload admits the boot roster even when there is no optional federation coordinator', async () => {
  const reads: unknown[] = [];
  const runtime = createAssistantServerFederation({ toolSurface: {
    readFederationAdmissions: async (...args) => { reads.push(args); return { connections: [], configFailures: [] }; },
    awaitFederation: async () => ({ settled: true }), federation: undefined,
    daemonCalls: { listToolsFor: async () => [], executor: { execute: async () => ({ status: 'cancelled', executionId: 'unused' }), cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null } },
  } });
  assert.equal(await runtime.reload({}), undefined);
  assert.deepEqual(reads, [[{}, {}]]);
});

test('daemon execution and catalog demand wait for admission and preserve their caller arguments', async () => {
  let release!: () => void;
  const admitted = new Promise<void>(resolve => { release = resolve; });
  const waits: unknown[] = [];
  const calls: unknown[] = [];
  const runtime = createAssistantServerFederation({ toolSurface: {
    readFederationAdmissions: async () => ({ connections: [], configFailures: [] }), federation: undefined,
    awaitFederation: async input => { waits.push(input); await admitted; return { settled: true }; },
    daemonCalls: { listToolsFor: async (...args) => { calls.push(['catalog', ...args]); return [{ id: 'site_read', description: 'Read site' }]; },
      executor: { execute: async (...args) => { calls.push(['execute', ...args]); return { status: 'cancelled', executionId: 'execution-7' }; },
        cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null } },
  } });
  const call = { toolId: 'site_read', input: { page: 'about' }, principal: { id: 'owner' }, run: { id: 'run-7' } };
  const execution = runtime.daemonCalls.executor.execute(call, {});
  const catalog = runtime.daemonCalls.listToolsFor({ principalId: 'owner' }, {});
  assert.deepEqual(waits, [{ timeoutMs: 5000 }, { timeoutMs: 5000 }]);
  assert.deepEqual(calls, [], 'neither request reaches the surface before admission');
  release();
  assert.deepEqual(await execution, { status: 'cancelled', executionId: 'execution-7' });
  assert.deepEqual(await catalog, [{ id: 'site_read', description: 'Read site' }]);
  assert.deepEqual(calls, [['execute', call, {}], ['catalog', { principalId: 'owner' }, {}]]);
});

test('a lowered roster with no local lowering port still refreshes admissions after the daemon Stop', async t => {
  resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests();
  t.after(() => { resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests(); });
  let read!: () => void;
  const reloaded = new Promise<void>(resolve => { read = resolve; });
  const reads: unknown[] = [];
  const runtime = createAssistantServerFederation({ toolSurface: {
    readFederationAdmissions: async (...args) => { reads.push(args); read(); return { connections: [], configFailures: [] }; },
    awaitFederation: async () => ({ settled: true }), federation: undefined,
    daemonCalls: { listToolsFor: async () => [], executor: { execute: async () => ({ status: 'cancelled', executionId: 'unused' }), cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null } },
  } });
  runtime.registerRosterListener({});
  await notifyExternalMcpRosterChanged({ lowered: { serverIds: ['mail'] }, waitMs: 100 });
  await reloaded;
  assert.deepEqual(reads, [[{}, {}]]);
});

test('confirmed Stop is acknowledged without waiting for optional discovery reload', async t => {
  resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests();
  t.after(() => { resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests(); });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  let stopped = false;
  const runtime = createAssistantServerFederation({ toolSurface: {
    readFederationAdmissions: async () => { await held; return { connections: [], configFailures: [] }; },
    awaitFederation: async () => ({ settled: true }), federation: undefined,
    daemonCalls: { listToolsFor: async () => [], executor: { execute: async () => ({ status: 'cancelled', executionId: 'unused' }), cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null } },
  } }, { lowerLocal: async change => { assert.deepEqual(change, { serverIds: ['mail'] }); stopped = true; } });
  runtime.registerRosterListener({}, {});
  try { await notifyExternalMcpRosterChanged({ lowered: { serverIds: ['mail'] }, waitMs: 100 }); }
  finally { release(); }
  assert.equal(stopped, true);
});

test('a discovery reload failure records once and leaves the last good catalog available', async t => {
  resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests();
  t.after(() => { resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests(); });
  const incidents = createRouteIncidentReporter();
  const catalog = [{ id: 'site_read', description: 'Read site' }];
  let stopped = false;
  const runtime = createAssistantServerFederation({ toolSurface: {
    readFederationAdmissions: async () => { throw new Error('roster read failed'); },
    awaitFederation: async () => ({ settled: true }), federation: undefined,
    daemonCalls: { listToolsFor: async () => catalog, executor: { execute: async () => ({ status: 'cancelled', executionId: 'unused' }), cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null } },
  } }, { reporter: incidents.reporter, lowerLocal: async () => { stopped = true; } });
  runtime.registerRosterListener({}, {});
  await notifyExternalMcpRosterChanged({ lowered: { serverIds: ['mail'] }, waitMs: 100 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, true);
  assert.deepEqual(await runtime.daemonCalls.listToolsFor({ principalId: 'owner' }, {}), catalog);
  assert.deepEqual(incidents.reports.map(report => report.context.operation), ["assistant.federation.reload-after-lowering"]);
});
