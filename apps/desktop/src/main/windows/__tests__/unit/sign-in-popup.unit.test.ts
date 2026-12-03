import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { loadSignInPopup } from '../../sign-in-popup.ts';

test('failed sign-in navigation retires the popup and offers a reference to the parent', async () => {
  const errorId = 'ERR-0000-0000-0000-0001';
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-11-28T00:00:00Z' });
  const actions: unknown[] = [];
  await loadSignInPopup({ url: 'https://example.test/sign-in?token=PRIVATE', reporter,
    popup: {
      isDestroyed: () => false, destroy: () => { actions.push('retire'); },
      loadURL: async () => { throw new Error('PRIVATE'); },
    },
    offerRecovery: async (input) => { actions.push(input); },
  });
  assert.deepEqual(actions, ['retire', { errorId }]);
  assert.equal(reports[0]?.context.incidentId, errorId);
});

test('closing an in-flight sign-in popup needs no incident or notification', async () => {
  const { reporter, reports } = createRecordingReporter({ ids: [], iso: '2026-11-28T00:00:00Z' });
  let closed = false, cancel!: () => void;
  const loading = loadSignInPopup({ url: 'https://example.test/sign-in', reporter,
    popup: { isDestroyed: () => closed, destroy: () => assert.fail('already closed'),
      loadURL: () => new Promise((_resolve, reject) => { cancel = () => reject(new Error('closed')); }) },
    offerRecovery: async () => assert.fail('no recovery on closure'),
  });
  closed = true;
  cancel();
  await loading;
  assert.deepEqual(reports, []);
});
