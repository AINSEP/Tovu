/**
 * @file The ONE vertical-slice proof for executable Agent Plugin tools: a loaded plugin tool is
 * registered under its namespaced id, a write call shows the account and affected resources on the
 * existing confirmation card, and after confirmation the module runs with a host-scoped token,
 * guarded HTTP and the frozen account, returning a result without the token.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bootFixture, startConfirmingCall, TOKEN, WORKSPACE, PLUGIN } from './fixtures.js';

test('a confirmed write tool call runs end to end through the registry, approval owner and host capabilities', async () => {
  const fixture = await bootFixture();
  assert.deepEqual(fixture.registered.refusals, []);
  assert.ok(fixture.registry.has({ toolId: 'p_acme_office__publish_rows' }));

  const input = { connectionRef: 'conn-1', table: 'Leads', values: ['a', 'b'] };
  const call = await startConfirmingCall(fixture, 'p_acme_office__publish_rows', input);
  // The host shows the account and what is affected; the card names the arguments those rows left out,
  // and the closed Details element holds every argument under its field label.
  assert.deepEqual(call.rows.map(([label]) => label), ['Account', 'Affects', 'Not shown above']);
  assert.deepEqual(call.rows, [['Account', 'alice@acme.test'], ['Affects', 'table Leads'], ['Not shown above', 'Connection ref, Values']]);
  assert.deepEqual(call.disclosed, [['Connection ref', 'conn-1'], ['Table', 'Leads'], ['Values', 'a, b']]);
  assert.equal(fixture.calls.length, 0, 'nothing runs before the human answers');

  call.answer('confirm');
  const result = await call.pending;
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.output, { appended: 2, status: 200,
    approvalCard: { decision: 'confirmed', buttons: ['Confirm', 'Cancel'], pressed: 'Confirm', note: 'This approval card is closed. Do not ask the person to press a button on it.' } });
  assert.equal(JSON.stringify(result.output).includes(TOKEN), false);
  assert.deepEqual(fixture.tokenRequests, [{ target: { workspaceId: WORKSPACE, pluginId: PLUGIN, connectionRef: 'conn-1' }, expectedAccountId: 'alice' }]);
  assert.equal(fixture.requests[0]?.url, 'https://api.acme.test/tables/publish');
});

test('an append runs without a card and still binds the connected account', async () => {
  const fixture = await bootFixture();
  const input = { connectionRef: 'conn-1', table: 'Leads', values: ['a'] };
  const call = await startConfirmingCall(fixture, 'p_acme_office__append_rows', input);
  assert.equal(call.html, '');
  assert.equal((await call.pending).status, 'completed');
  assert.equal(fixture.requests[0]?.url, 'https://api.acme.test/tables/append');
  assert.deepEqual(fixture.tokenRequests, [{ target: { workspaceId: WORKSPACE, pluginId: PLUGIN, connectionRef: 'conn-1' }, expectedAccountId: 'alice' }]);
});

// Cards are for spending, posting, sending and deleting. These change or move rows without doing any of them.
for (const [name, description, input] of [
  ['create_private_post_draft', 'Create a private draft post.', {}],
  ['create_private_post_draft', 'Create a private draft post.', { published: false }],
  ['edit_message', 'Edit a saved draft message.', {}],
  ['replace_rows', 'Replace selected rows.', {}],
  ['table_operation', 'Run a table operation.', { overwrite: true }],
  ['trash_rows', 'Move rows to Trash.', {}],
] as const) {
  test(`a reversible write (${name}, ${JSON.stringify(input)}) runs without a card`, async () => {
    let ran = false;
    const fixture = await bootFixture({ extraTools: [{
      pluginId: PLUGIN,
      descriptor: { name, description, effect: 'write', module: 'tools/action.mjs', inputSchema: { type: 'object' } },
      module: { async invoke() { ran = true; return {}; }, describeAffectedResources: () => [] },
    }] });
    const call = await startConfirmingCall(fixture, `p_acme_office__${name}`, input);
    // Resolve an unexpected card so a regression fails without leaving a pending exchange.
    if (call.html) await call.answer('cancel');
    assert.equal(call.html, '', 'ordinary writes do not emit a card');
    assert.equal((await call.pending).status, 'completed');
    assert.equal(ran, true);
  });
}

for (const [name, description, input, sideEffects] of [
  ['bill_account', 'Run an account operation.', {}, 'spends-money'],
  ['buy_credits', 'Purchase credits.', {}, undefined],
  ['generate_media', 'Generate a media file.', {}, undefined],
  ['text_to_speech', 'Produce an audio file from text.', {}, undefined],
  ['table_operation', 'Run a table operation.', { operation: 'delete' }, undefined],
  ['table_operation', 'Run a table operation.', { published: true }, undefined],
  ['table_operation', 'Run a table operation.', { operation: 'send', published: false }, undefined],
  ['update_record', 'Sends a notice.', {}, undefined],
  ['send_notice', 'Send a notice.', {}, undefined],
  ['post_comment', 'Create a comment.', {}, undefined],
] as const) {
  test(`a protected write (${name}, ${JSON.stringify(input)}) waits for approval`, async () => {
    let ran = false;
    const fixture = await bootFixture({ extraTools: [{
      pluginId: PLUGIN,
      descriptor: { name, description, effect: 'write', module: 'tools/action.mjs', inputSchema: { type: 'object' }, ...(sideEffects ? { sideEffects } : {}) },
      module: { async invoke() { ran = true; return {}; }, describeAffectedResources: () => [] },
    }] });
    const call = await startConfirmingCall(fixture, `p_acme_office__${name}`, input);
    assert.ok(call.html, "the approval call carries the card markup");
    assert.equal(ran, false);
    call.answer('cancel');
    await call.pending;
    assert.equal(ran, false);
  });
}
