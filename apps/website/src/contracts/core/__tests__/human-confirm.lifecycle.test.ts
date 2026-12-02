import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { requireInputRecord, type SurfaceEmission, type ToolExecutionContext } from '@jini-ai/core';

import { approvalToolHandler, humanConfirmedToolHandler, requireHumanConfirm } from '../human-confirm.js';
import { refuseUnexpectedKeys, refuseUnexpectedKeysPort } from "@jini-ai/core";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


// Author Checklist (F2.3/F3.4/F3.5/F6.2/F7.1/F7.6/F7.7): run the real helper,
// exchange store and AbortSignal; pin deadlines and IDs; settle owned work in cleanup.
// Counterexamples: drop alternative.choice from the card, omit closeOnAbort,
// ignore an already-aborted signal, or leave an exchange open after send rejects.
// Source mutations are intentionally not applied: this dispatch forbids source edits.
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(t: TestContext, aborted = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-10-04T00:00:00.000Z') });
  const controller = new AbortController();
  if (aborted) controller.abort();
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => 'confirmation-42' }, defaultChannel: "mcp-ui" }, { idleTtlMs: 100, maxLifetimeMs: 1_000 });
  const emitted: SurfaceEmission[] = [];
  const ctx: ToolExecutionContext = {
    executionId: 'execution-42', principal: { id: 'operator-9' }, run: { id: 'run-42' },
    input: {}, signal: controller.signal,
  };
  const spec: HumanConfirmSpec = {
    toolId: 'fixture_confirm_action', errorCode: 'FIXTURE', title: 'Approve this action?',
    details: [{ label: 'File', value: 'notes.txt' }], confirmLabel: 'Allow once',
    alternatives: [{ id: 'allow-chat', label: 'Allow for this chat', choice: 'chat' }],
  };
  t.after(async () => {
    controller.abort();
    t.mock.timers.tick(1_000);
    await turn();
  });
  const answer = (params: Record<string, unknown>) => store.deliver({ exchangeId: 'confirmation-42', principalId: 'operator-9', params }, { toolId: 'fixture_confirm_action' });
  return { controller, store, ctx, spec, emitted, answer,
    emitSurface: async (surface: SurfaceEmission) => { emitted.push(surface); },
  };
}

// F1.1/F2.5/F3.6: inspect the emitted artifact, not a mocked builder's arguments.
// Its action payload is the transport contract; literal expected decisions and IDs
// do not come from the builder, helper constants, or the code under test.
test('the emitted card addresses this exchange and carries distinct confirm, alternative and cancel payloads', async (t) => {
  const h = harness(t);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.emitted[0].channel, 'mcp-ui');
  const { resource } = h.emitted[0].payload as { resource: { resource: { uri: string; text: string } } };
  assert.equal(resource.resource.uri, 'ui://tovu/fixture-confirm-action/confirmation-42');
  assert.match(resource.resource.text, /"done":"Response received\."/);
  assert.doesNotMatch(resource.resource.text, /"done":"Done\."/);
  const plan = /\bvar PLAN = ([^\n]+);/.exec(resource.resource.text);
  assert.ok(plan, 'the HTML sent to the host must contain its button action payloads');
  assert.deepEqual(JSON.parse(plan[1]), {
    confirm: { toolName: 'fixture_confirm_action', params: { __exchangeId: 'confirmation-42', decision: 'confirm' } },
    'allow-chat': { toolName: 'fixture_confirm_action', params: { __exchangeId: 'confirmation-42', decision: 'confirm', choice: 'chat' } },
    cancel: { toolName: 'fixture_confirm_action', params: { __exchangeId: 'confirmation-42', decision: 'cancel' } },
  });
  assert.deepEqual(h.answer({ decision: 'confirm', choice: 'chat' }), { ok: true });
  assert.deepEqual(await pending, { confirmed: true, choice: 'chat' });
  assert.equal(h.store.size(), 0);
});

test('aborting a parked confirmation abandons it and refuses a late confirm', async (t) => {
  const h = harness(t);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.store.size(), 1);
  h.controller.abort();
  assert.deepEqual(await pending, { confirmed: false, reason: 'abandoned' });
  assert.equal(h.store.size(), 0);
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: false, reason: 'unknown-or-closed' });
});

// F3.5/F6.2: subscribing after AbortSignal.abort() cannot receive a past event.
// Advance the owned deadline so the faulty code yields a precise wrong outcome,
// rather than relying on an unbounded wait to demonstrate the defect.
test('an already-aborted confirmation is abandoned without emitting a new card', async (t) => {
  const h = harness(t, true);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  t.mock.timers.tick(100);
  assert.deepEqual(await pending, { confirmed: false, reason: 'abandoned' });
  assert.deepEqual(h.emitted, []);
  assert.equal(h.store.size(), 0);
});

// F6.2/F6.5: propagating the send error alone misses the leaked redeemable exchange.
// Read the real store's routing result before cleanup expires the leaked exchange.
test('a failed surface delivery rejects with the original error and closes its exchange', async (t) => {
  const h = harness(t);
  const failure = new Error('surface stream disconnected');
  await assert.rejects(requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, {
    emitSurface: async () => { throw failure; },
  }), (error) => error === failure);
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: false, reason: 'unknown-or-closed' });
  assert.equal(h.store.size(), 0);
});

test('a headless call is refused before an exchange is opened', async (t) => {
  const h = harness(t);
  await assert.rejects(requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }), {
    message: 'FIXTURE_NO_CONFIRMATION_CHANNEL: fixture_confirm_action: this execution context has no interactive confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed.',
  });
  assert.equal(h.store.size(), 0);
});

test('a confirmation expires without granting the action', async (t) => {
  const h = harness(t);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  t.mock.timers.tick(100);
  assert.deepEqual(await pending, { confirmed: false, reason: 'expired' });
  assert.equal(h.store.size(), 0);
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: false, reason: 'unknown-or-closed' });
});

test('the card renders its description, warning, danger styling and custom cancel label', async (t) => {
  const h = harness(t);
  const spec = { ...h.spec, description: 'Only the selected file', warning: 'This cannot be undone', danger: true, cancelLabel: 'Keep file' };
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec }, { emitSurface: h.emitSurface });
  await turn();
  const { resource } = h.emitted[0].payload as { resource: { resource: { text: string } } };
  assert.match(resource.resource.text, /Only the selected file/);
  assert.match(resource.resource.text, /This cannot be undone/);
  assert.match(resource.resource.text, /Keep file/);
  assert.match(resource.resource.text, /class="[^"]*mcpui-button-danger[^"]*"/);
  h.answer({ decision: 'cancel' });
  assert.deepEqual(await pending, { confirmed: false, reason: 'declined' });
});

for (const [reason, result] of [
  ['declined', { cancelled: true, note: 'The user cancelled. Nothing was changed.' }],
  ['expired', { cancelled: false, reason: 'expired', note: 'The user did not answer the confirmation dialog before it expired. Nothing was changed. Do not retry this action or reopen its confirmation automatically. Tell the user it expired and nothing changed, then wait for a new explicit request.' }],
  ['abandoned', { cancelled: false, reason: 'abandoned', note: 'The confirmation dialog was closed because the run ended. Nothing was changed.' }],
] as const) test(`a ${reason} confirmation returns the precise model-facing refusal`, () => {
  assert.deepEqual(notConfirmedResult({ confirmed: false, reason }), result);
});

test('allowed input keys pass and the first unexpected key is named even when it is empty', () => {
  assert.equal(refuseUnexpectedKeys({ input: { id: 'file' }, allowed: ['id'] }), undefined);
  assert.equal(refuseUnexpectedKeys({ input: {}, allowed: [] }), undefined);
  assert.equal(refuseUnexpectedKeysPort({ id: 'file' }, ['id']), undefined);
  assert.throws(() => refuseUnexpectedKeysPort({ confirm: true, token: 'forged' }, []), {
    message: "'confirm' is not an input of this tool. Only a click in the confirm dialog confirms it — nothing in the tool input can.",
  });
  assert.throws(() => refuseUnexpectedKeys({ input: { id: 'file', confirm: true, token: 'forged' }, allowed: ['id'] }), {
    message: "'confirm' is not an input of this tool. Only a click in the confirm dialog confirms it — nothing in the tool input can.",
  });
  assert.throws(() => refuseUnexpectedKeys({ input: { '': true }, allowed: [] }), {
    message: "'' is not an input of this tool. Only a click in the confirm dialog confirms it — nothing in the tool input can.",
  });
});

test('the compatibility handler prepares, asks and runs with the authenticated human confirmer', async (t) => {
  const h = harness(t);
  const handler = humanConfirmedToolHandler({ surfaceExchanges: h.store }, {
    flag: 'removed',
    prepare: async ({ ctx }) => ({ file: requireInputRecord({ input: ctx.input }).file }),
    dialog: (prepared) => ({ ...h.spec, details: [{ label: 'File', value: String(prepared.file) }] }),
    run: async ({ prepared, confirmer }) => ({ removed: prepared.file, confirmer }),
  });
  const pending = handler({ ...h.ctx, input: { file: 'notes.txt' } }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  h.answer({ decision: 'confirm' });
  assert.deepEqual(await pending, { removed: 'notes.txt', confirmer: { id: 'operator-9', kind: 'user' } });
});

test('the default approval handler reports cancellation under executed and never runs the effect', async (t) => {
  const h = harness(t);
  let effects = 0;
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async () => 'file', describe: () => h.spec,
    run: async () => { effects++; },
  });
  const pending = handler(h.ctx, { emitSurface: h.emitSurface });
  await turn();
  h.answer({ decision: 'cancel' });
  assert.deepEqual(await pending, { executed: false, cancelled: true, note: 'The user cancelled. Nothing was changed.' });
  assert.equal(effects, 0);
});

test('a delivered confirmation leaves execution pending until the real effect completes', async t => {
  const h = harness(t);
  let finish!: () => void;
  const effect = new Promise<void>(resolve => { finish = resolve; });
  let executions = 0, settled = false;
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async () => ({}), describe: () => h.spec,
    run: async () => { executions++; await effect; return { committed: true }; },
  });
  const result = handler(h.ctx, { emitSurface: h.emitSurface });
  void result.then(() => { settled = true; });
  await turn();
  assert.equal(executions, 0);
  assert.equal(settled, false);
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: true });
  await turn();
  assert.equal(executions, 1);
  assert.equal(settled, false, 'delivery is not execution completion');
  finish();
  assert.deepEqual(await result, { committed: true });
});

test('an approval that does not require asking runs with its prepared value and no card', async (t) => {
  const h = harness(t);
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async () => ({ file: 'notes.txt' }), describe: () => h.spec,
    run: async ({ prepared, confirmer }) => ({ ...prepared, confirmer }),
  }, { ask: ({ prepared }) => prepared.file !== 'notes.txt' });
  assert.deepEqual(await handler(h.ctx), { file: 'notes.txt', confirmer: { id: 'operator-9', kind: 'user' } });
  assert.equal(h.store.size(), 0);
});

test('a remembered approval uses the prepared key and skips a new card', async (t) => {
  const h = harness(t);
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async () => ({ key: 'chat:42' }), describe: () => h.spec,
    run: async ({ prepared }) => ({ approved: prepared.key }),
  }, { rememberKey: ({ prepared }) => prepared.key, remembered: {
    has: async ({ key }) => key === 'chat:42',
    grant: async () => { throw new Error('existing grant must not be rewritten'); },
  } });
  assert.deepEqual(await handler(h.ctx), { approved: 'chat:42' });
  assert.equal(h.store.size(), 0);
});

test('custom declined results handle an abort before preparation', async (t) => {
  const h = harness(t, true);
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async () => { throw new Error('aborted work must not prepare'); },
    describe: () => h.spec, run: async () => { throw new Error('aborted work must not run'); },
  }, { declined: ({ reason, prepared }) => ({ refused: reason, prepared: prepared ?? null }) });
  assert.deepEqual(await handler(h.ctx), { refused: 'abandoned', prepared: null });
  assert.equal(h.store.size(), 0);
});

test('L079: empty description and warning are omitted, cancel label stays empty, and non-string choice is ignored', async t => {
  const h = harness(t);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: {
    ...h.spec, description: '', warning: '', cancelLabel: '', alternatives: [],
  } }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  const { resource } = h.emitted[0].payload as { resource: { resource: { text: string } } };
  const html = resource.resource.text;
  assert.match(html, /<h1 class="mcpui-title">Approve this action\?<\/h1>/);
  assert.match(html, /data-mcpui-action="confirm"[^>]*>Allow once<\/button>/);
  assert.doesNotMatch(html, /<p class="mcpui-(?:description|warning)">/);
  const cancel = /<button\b[^>]*data-mcpui-action="cancel"[^>]*>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(cancel, 'the emitted card must still offer cancel');
  assert.equal(cancel[1], '', 'an empty cancelLabel must not fall back to Cancel');
  h.answer({ decision: 'confirm', choice: 42 });
  assert.deepEqual(await pending, { confirmed: true });
  assert.equal(h.store.size(), 0);
});

// L11 Stryker: `requireChatDeleteGrant({ surfaces, toolId, principalId })` → `{}` survived at both
// call sites, and so did the `!outcome.confirmed || answer.status !== "received"` short-circuit.
// A permanent-delete tool id makes the grant port load-bearing; record exactly what it is asked.
function grantHarness(t: TestContext, decide: (call: { toolId: string; principalId?: string }, index: number) => void) {
  const h = harness(t);
  const calls: Array<{ toolId: string; principalId?: string }> = [];
  const surfaces = { surfaceExchanges: h.store, assertChatDeleteAllowed: async (call: { toolId: string; principalId?: string }) => {
    calls.push(call); decide(call, calls.length - 1);
  } };
  const spec: HumanConfirmSpec = { ...h.spec, toolId: 'trash_empty' };
  const answer = (params: Record<string, unknown>) => h.store.deliver({ exchangeId: 'confirmation-42', principalId: 'operator-9', params }, { toolId: 'trash_empty' });
  return { ...h, calls, surfaces, spec, answer };
}

test('a permanent-delete confirm reads the grant for exactly this tool and principal, before the card and again after the click', async (t) => {
  const h = grantHarness(t, () => {});
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: h.surfaces, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  assert.deepEqual(h.calls, [{ toolId: 'trash_empty', principalId: 'operator-9' }]);
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: true });
  assert.deepEqual(await pending, { confirmed: true });
  assert.deepEqual(h.calls, [{ toolId: 'trash_empty', principalId: 'operator-9' }, { toolId: 'trash_empty', principalId: 'operator-9' }]);
});

test('a grant refused for this principal rejects before any card is emitted', async (t) => {
  const refusal = new Error('chat deletes not granted to operator-9');
  const h = grantHarness(t, (call) => { if (call.principalId === 'operator-9') throw refusal; });
  await assert.rejects(requireHumanConfirm({ ctx: h.ctx, surfaces: h.surfaces, spec: h.spec }, { emitSurface: h.emitSurface }), (error) => error === refusal);
  assert.deepEqual(h.emitted, []);
  assert.equal(h.store.size(), 0);
});

test('a grant revoked while the card is open refuses the confirm instead of returning confirmed', async (t) => {
  const revoked = new Error('grant revoked');
  const h = grantHarness(t, (_call, index) => { if (index === 1) throw revoked; });
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: h.surfaces, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  h.answer({ decision: 'confirm' });
  await assert.rejects(pending, (error) => error === revoked);
  assert.equal(h.calls.length, 2);
});

test('a cancel does not re-read the grant and returns the declined outcome', async (t) => {
  const h = grantHarness(t, () => {});
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: h.surfaces, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  h.answer({ decision: 'cancel' });
  assert.deepEqual(await pending, { confirmed: false, reason: 'declined' });
  assert.equal(h.calls.length, 1);
});

test('a permanent-delete tool without the grant port is refused with the chat-delete refusal', async (t) => {
  const h = harness(t);
  await assert.rejects(requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: { ...h.spec, toolId: 'trash_empty' } }, { emitSurface: h.emitSurface }),
    { name: 'ToolInputError', message: /^trash_empty: permanent deletes from chat are disabled\./ });
  assert.deepEqual(h.emitted, []);
});

test('a choice that was not offered on the card is dropped from the outcome', async (t) => {
  const h = harness(t);
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec: h.spec }, { emitSurface: h.emitSurface });
  await turn();
  h.answer({ decision: 'confirm', choice: 'site' });
  assert.deepEqual(await pending, { confirmed: true });
});

// Stryker re-score (F7): the batch card's combined description (L198–205) had no coverage. It is
// the one card a human sees for a multi-target permanent delete, so every element is asserted.
test('a batch approval shows one combined card naming every selection, de-duplicating warnings, and runs each item once on confirm', async (t) => {
  const h = harness(t);
  const ran: string[] = [];
  const handler = approvalToolHandler({ surfaces: { surfaceExchanges: h.store },
    prepare: async ({ ctx }) => String(requireInputRecord({ input: ctx.input }).file),
    describe: ({ prepared }) => ({ ...h.spec, title: `Delete ${prepared}?`, details: [{ label: 'File', value: prepared }],
      warning: prepared === 'b.txt' ? '' : 'There is no undo.', alternatives: [] }),
    run: async ({ prepared }) => { ran.push(prepared); return { removed: prepared }; },
  }, { batch: true });
  const pending = handler({ ...h.ctx, input: { items: [{ file: 'a.txt' }, { file: 'b.txt' }, { file: 'c.txt' }] } }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1, 'one card for the whole batch');
  const { resource } = h.emitted[0].payload as { resource: { resource: { text: string } } };
  const html = resource.resource.text;
  assert.match(html, /Permanently delete 3 selections\?/);
  assert.match(html, /Review every target below\. One Confirm click approves this entire batch; there is no undo\./);
  for (const [index, file] of ['a.txt', 'b.txt', 'c.txt'].entries()) {
    assert.match(html, new RegExp(`Selection ${index + 1}`));
    assert.match(html, new RegExp(`Delete ${file.replace('.', '\\.')}\\?`));
  }
  assert.doesNotMatch(html, /Selection 0|Selection 4/);
  assert.equal(html.split('There is no undo.').length - 1, 1, 'the shared warning appears once');
  h.answer({ decision: 'confirm' });
  await pending;
  assert.deepEqual(ran, ['a.txt', 'b.txt', 'c.txt']);
});


test('a grant revoked while a real host card is displayed prevents the writer', async (t) => {
  const revoked = new Error('grant revoked');
  let granted = true;
  let writes = 0;
  const h = grantHarness(t, () => { if (!granted) throw revoked; });
  const handler = approvalToolHandler({ surfaces: h.surfaces,
    prepare: async () => ({}), describe: () => h.spec,
    run: async () => { writes++; },
  });
  const pending = handler(h.ctx, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  const { resource } = h.emitted[0].payload as { resource: { resource: { uri: string; text: string } } };
  assert.equal(resource.resource.uri, 'ui://tovu/trash-empty/confirmation-42');
  assert.match(resource.resource.text, /Approve this action\?/);
  granted = false;
  assert.deepEqual(h.answer({ decision: 'confirm' }), { ok: true });
  await assert.rejects(pending, (error) => error === revoked);
  assert.equal(writes, 0);
  assert.equal(h.calls.length, 2);
});

for (const omitMail of [false, true]) {
  test(`the confirmation card ${omitMail ? 'omits already-stated access rows' : 'includes every access row by default'} and preserves domain details`, async t => {
    const h = harness(t);
    const spec: HumanConfirmSpec = { ...h.spec, access: { resources: [
      { id: 'mail', label: 'Mail tools', scope: { personId: 'operator-9' }, previous: 'mail-blocked', proposed: 'mail-readable', revision: 'mail-r1' },
      { id: 'calendar', label: 'Calendar tools', scope: { personId: 'operator-9' }, previous: 'calendar-blocked', proposed: 'calendar-readable', revision: 'calendar-r2' },
    ] }, ...(omitMail ? { accessRowsStatedInDetails: ['mail'] } : {}) };
    const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec }, { emitSurface: h.emitSurface });
    await turn();
    assert.equal(h.emitted.length, 1);
    const { resource } = h.emitted[0].payload as { resource: { resource: { text: string } } };
    const rows = [...resource.resource.text.matchAll(/<dt>([^<]+)<\/dt><dd>([\s\S]*?)<\/dd>/g)];
    assert.deepEqual(rows.map(row => row[1]), omitMail
      ? ['Resource', 'Calendar tools', 'File']
      : ['Resource', 'Mail tools', 'Resource', 'Calendar tools', 'File']);
    const values = new Map(rows.map(row => [row[1], row[2]]));
    assert.equal(values.get('File'), 'notes.txt');
    assert.equal(values.get('Resource'), 'Calendar tools');
    const changes = rows.filter(row => row[1] !== 'Resource' && row[1] !== 'File').map(row => [row[1],
      [...row[2].matchAll(/<span class="mcpui-hint">(Before|After)<\/span>([^<]*)/g)].map(match => [match[1], match[2]]),
    ]);
    const calendarChange = ['Calendar tools', [['Before', 'calendar-blocked'], ['After', 'calendar-readable']]];
    assert.deepEqual(changes, omitMail ? [calendarChange] : [
      ['Mail tools', [['Before', 'mail-blocked'], ['After', 'mail-readable']]], calendarChange,
    ]);
    assert.deepEqual(h.answer({ decision: 'cancel' }), { ok: true });
    assert.deepEqual(await pending, { confirmed: false, reason: 'declined' });
    assert.equal(h.store.size(), 0);
  });
}

test('the confirmation card retains the technical disclosure and escapes its neutral notice', async t => {
  const h = harness(t);
  const spec: HumanConfirmSpec = { ...h.spec,
    detailDisclosure: { label: 'Review technical details', details: [{ label: 'Audit code', value: 'request-17' }] },
    notice: 'Only <selected> targets & no others.',
  };
  const pending = requireHumanConfirm({ ctx: h.ctx, surfaces: { surfaceExchanges: h.store }, spec }, { emitSurface: h.emitSurface });
  await turn();
  assert.equal(h.emitted.length, 1);
  const { resource } = h.emitted[0].payload as { resource: { resource: { text: string } } };
  const html = resource.resource.text;
  const disclosure = /<details class="mcpui-detail-disclosure mcpui-technical-details">([\s\S]*?)<\/details>/.exec(html);
  assert.ok(disclosure, 'the technical details must remain in their disclosure');
  assert.match(disclosure[1], /<summary aria-expanded="false">Review technical details<\/summary>/);
  assert.match(disclosure[1], /<dt>Audit code<\/dt><dd>request-17<\/dd>/);
  assert.match(html, /<dt>File<\/dt><dd>notes\.txt<\/dd>/);
  const notice = /<p class="mcpui-notice"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  assert.ok(notice, 'the neutral explanation must reach the emitted card');
  assert.equal(notice[1], 'Only &lt;selected&gt; targets &amp; no others.');
  assert.deepEqual(h.answer({ decision: 'cancel' }), { ok: true });
  assert.deepEqual(await pending, { confirmed: false, reason: 'declined' });
  assert.equal(h.store.size(), 0);
});
