import assert from 'node:assert/strict';
import test from 'node:test';
import { React, act, createRoot, installDom } from './react-dom-harness';
import { useSiteToolConfirmation } from '../SiteToolConfirmation.hooks';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';

const directive = { kind: 'tool_confirmation' as const, challengeId: 'a'.repeat(22), title: 'Allow search?', summary: 'Search posts.' };

test('hook discards expiry, repeated clicks and teardown without posting an approval', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dom, restore } = installDom();
  const root = createRoot(dom.window.document.getElementById('root')!);
  let control!: ReturnType<typeof useSiteToolConfirmation>;
  const decisions: unknown[] = [];
  const confirm = async (input: unknown) => { decisions.push(input); return true; };
  function Host() {
    control = useSiteToolConfirmation({ confirm });
    return control.pending ? React.createElement('button', { ref: control.cancelRef }, 'Cancel') : null;
  }
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  await act(async () => root.render(React.createElement(Host)));
  act(() => { void control.decide({ allow: true }); });
  act(() => control.receive({ directive }));
  assert.equal(dom.window.document.activeElement?.textContent, 'Cancel');
  act(() => t.mock.timers.tick(60_000));
  assert.equal(control.pending, null);
  act(() => { void control.decide({ allow: true }); });
  assert.deepEqual(decisions, []);
  act(() => control.receive({ directive }));
  act(() => { void control.decide({ allow: false }); void control.decide({ allow: true }); });
  assert.deepEqual(decisions, [{ challengeId: directive.challengeId, allow: false }]);
  act(() => control.receive({ directive }));
  await act(async () => root.render(null));
  act(() => t.mock.timers.tick(60_000));
  assert.equal(decisions.length, 1);
});

for (const [allow, rejects] of [[true, false], [false, false], [true, true], [false, true]] as const) test(`failed React decision allow=${allow} rejects=${rejects} keeps the prompt for an explicit retry`, async t => {
  const { dom, restore } = installDom();
  const root = createRoot(dom.window.document.getElementById('root')!);
  let control!: ReturnType<typeof useSiteToolConfirmation>;
  let settle!: (ok: boolean) => void;
  const decisions: unknown[] = [];
  const confirm = (input: unknown) => {
    decisions.push(input);
    if (decisions.length > 1) return Promise.resolve(true);
    return new Promise<boolean>((resolve, reject) => {
      settle = ok => rejects ? reject(new Error("transport failed")) : resolve(ok);
    });
  };
  function Host() {
    control = useSiteToolConfirmation({ confirm });
    return control.pending ? React.createElement('button', { ref: control.cancelRef }, 'Cancel') : null;
  }
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  await act(async () => root.render(React.createElement(Host)));
  act(() => control.receive({ directive }));
  act(() => { void control.decide({ allow }); void control.decide({ allow }); });
  assert.equal(decisions.length, 1, 'an unresolved decision blocks a second send');
  assert.equal(control.pending, directive, 'sending keeps the same prompt');
  await act(async () => settle(false));
  assert.equal(control.pending, directive, 'failure leaves the same prompt');
  assert.equal(control.sendFailed, true, 'failure exposes the notice');
  await act(async () => { await control.decide({ allow }); });
  assert.deepEqual(decisions, [{ challengeId: directive.challengeId, allow }, { challengeId: directive.challengeId, allow }], 'the visitor explicitly retries the same decision');
  assert.equal(control.pending, null, 'successful retry clears the prompt');
  assert.equal(control.sendFailed, false, 'successful retry clears the notice');
});

for (const replacement of [false, true]) test(`late React failure cannot revive or change a prompt after replacement=${replacement}`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dom, restore } = installDom();
  const root = createRoot(dom.window.document.getElementById('root')!);
  let control!: ReturnType<typeof useSiteToolConfirmation>;
  let settle!: (ok: boolean) => void;
  const confirm = () => new Promise<boolean>(resolve => { settle = resolve; });
  function Host() {
    control = useSiteToolConfirmation({ confirm });
    return control.pending ? React.createElement('button', { ref: control.cancelRef }, 'Cancel') : null;
  }
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  await act(async () => root.render(React.createElement(Host)));
  act(() => control.receive({ directive }));
  act(() => { void control.decide({ allow: true }); });
  const next = { ...directive, challengeId: 'b'.repeat(22) };
  act(() => { if (replacement) control.receive({ directive: next }); else t.mock.timers.tick(60_000); });
  await act(async () => settle(false));
  assert.equal(control.pending, replacement ? next : null, 'late failure preserves the replacement or expired prompt');
  assert.equal(control.sendFailed, false, 'late failure cannot add a notice');
});

test('a rejected decision transport is logged and leaves the prompt retryable', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const { dom, restore } = installDom();
  const root = createRoot(dom.window.document.getElementById('root')!);
  let control!: ReturnType<typeof useSiteToolConfirmation>;
  const confirm = async (): Promise<boolean> => { throw new Error('transport failed'); };
  function Host() {
    control = useSiteToolConfirmation({ confirm });
    return control.pending ? React.createElement('button', { ref: control.cancelRef }, 'Cancel') : null;
  }
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  await act(async () => root.render(React.createElement(Host)));
  act(() => control.receive({ directive }));
  await act(async () => { await control.decide({ allow: true }); });
  assert.equal(warnings.mock.callCount(), 1, 'the transport failure is reported once');
  assert.equal(warnings.mock.calls[0]!.arguments[1], describeErrorForLog({ err: new Error('transport failed') }), 'the report describes the cause safely');
  assert.equal(control.sendFailed, true, 'the retry notice is shown');
});
