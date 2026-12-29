import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { act, closeHost, createRoot, dom } from '../../app-render-harness.js';
import { mountDesktopShell } from '../../desktop-shell-root.js';
import { registerShellRecoveryIpc } from '../../../product-telemetry-ipc.ts';
import type { ShellFailurePayload } from '../../../contracts/product-telemetry.js';

after(closeHost);

const errorId = 'ERR-0000-0000-0000-0001';
const shellUrl = 'file:///shell/index.html';

function shellRecovery() {
  type Handler = Parameters<Parameters<typeof registerShellRecoveryIpc>[0]['ipcMain']['handle']>[1];
  let handler!: Handler;
  const { reporter, reports, entries } = createRecordingReporter({ ids: [errorId], iso: '2026-11-28T00:00:00Z' });
  const native: string[] = [];
  registerShellRecoveryIpc({ ipcMain: { handle: (_channel, invoke) => { handler = invoke; } }, reporter,
    isShellPage: ({ url }) => url === shellUrl,
    recoverMount: ({ failure }) => {
      const result = reporter.record(failure);
      native.push(result.errorId);
      return result;
    },
  });
  const event = { sender: { getURL: () => shellUrl }, senderFrame: { url: shellUrl, parent: null } };
  return { reports, entries, native, report: async (payload: ShellFailurePayload) => handler(event, payload) };
}

test('the actual desktop mount shows the recorded reference and can retry its child', async t => {
  t.mock.method(console, 'error', () => {});
  const recovery = shellRecovery();
  const element = dom.window.document.createElement('div');
  element.id = 'root';
  dom.window.document.body.append(element);
  const root = createRoot(element);
  t.after(async () => { await act(async () => root.unmount()); element.remove(); });
  let broken = true;
  function Projects() {
    if (broken) throw new Error('PRIVATE_RENDER_FAILURE');
    return <div>Projects are available</div>;
  }
  await act(async () => {
    mountDesktopShell({ document: dom.window.document, createRoot: () => root, app: <Projects />, report: recovery.report });
  });
  assert.match(element.querySelector('[role="alert"]')?.textContent ?? '', new RegExp(errorId));
  assert.doesNotMatch(element.textContent ?? '', /PRIVATE_RENDER_FAILURE/);
  assert.equal(recovery.reports.length, 1);
  assert.equal(recovery.reports[0]?.context.incidentId, errorId);
  assert.ok(JSON.stringify(recovery.entries[0]).includes(errorId));
  assert.deepEqual(recovery.native, []);
  broken = false;
  await act(async () => element.querySelector('button')!.click());
  assert.match(element.textContent ?? '', /Projects are available/);
});

test('a missing desktop mount node reaches the shell-only native recovery owner once', async () => {
  const recovery = shellRecovery();
  mountDesktopShell({ document: { getElementById: () => null }, createRoot: () => assert.fail('no mount node'),
    app: null, report: recovery.report });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(recovery.native, [errorId]);
  assert.equal(recovery.reports.length, 1);
});

test('a failed shell incident report logs its reason locally', async t => {
  const logs = t.mock.method(console, 'debug', () => {});
  mountDesktopShell({
    document: { getElementById: () => null },
    createRoot: () => assert.fail('no mount node'),
    app: null,
    report: async () => { throw new Error('Incident bridge disconnected'); },
  });
  await new Promise(resolve => setImmediate(resolve));

  assert.match(JSON.stringify(logs.mock.calls.map(call => call.arguments)), /Incident bridge disconnected/);
});
