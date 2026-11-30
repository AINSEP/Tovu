// Unexpected daemon loss must recover both default-ID sites without restarting either server.
// Observe automatic replacement before fresh demand; interrupted runs are never replayed.
import { test } from '@playwright/test';
import { checkAssistantSites } from './_assistant-release-gate.js';

test('two default-ID sites recover fresh directory-bound runs after their shared daemon crashes', async () => {
  test.setTimeout(600_000);
  await checkAssistantSites({ names: ['daemon-recovery-a', 'daemon-recovery-b'], exerciseDaemonCrash: true }, {});
});
