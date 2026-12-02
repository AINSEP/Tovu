import assert from 'node:assert/strict';
import test from 'node:test';
import { deploymentRefusal } from '../../consent-refusal.js';

test('deployment refusal preserves every blocking problem and requires reviewed publication choices', () => {
  const problems = [
    { code: 'UNDECLARED_SCRIPT', message: 'Declare the analytics script.', field: 'scripts.analytics' },
    { code: 'POLICY_MISSING', message: 'Publish a privacy policy.' },
  ];

  assert.deepEqual(deploymentRefusal({ problems }), {
    code: 'CONSENT_REVIEW_REQUIRED',
    error: 'Review cookie consent before publishing this site.',
    blockingProblems: [
      { code: 'UNDECLARED_SCRIPT', message: 'Declare the analytics script.', field: 'scripts.analytics' },
      { code: 'POLICY_MISSING', message: 'Publish a privacy policy.' },
    ],
    choices: [
      { id: 'fix-now', label: 'Fix now', href: '/consent?tab=overview', action: 'Review declarations, the privacy policy and readiness before publishing again.' },
      { id: 'publish-without-banner', label: 'Publish without banner', href: '/consent?tab=rules&intent=publish-without-banner', action: 'Explicitly save enabled:false through PUT consent/settings, POST consent/publish with current revision ids, then retry deployment.', warning: 'This disables the banner and optional-content enforcement on the live site too. Optional scripts may run without a visitor choice.' },
    ],
  });
  assert.deepEqual(problems, [
    { code: 'UNDECLARED_SCRIPT', message: 'Declare the analytics script.', field: 'scripts.analytics' },
    { code: 'POLICY_MISSING', message: 'Publish a privacy policy.' },
  ]);
});

test('separate deployment refusals keep review choices independent even with no blocking problems', () => {
  const first = deploymentRefusal({ problems: [] }, {});
  first.choices[0]!.href = '/changed-by-consumer';

  const second = deploymentRefusal({ problems: [] }, {});
  assert.equal(second.code, 'CONSENT_REVIEW_REQUIRED');
  assert.deepEqual(second.blockingProblems, []);
  assert.deepEqual(second.choices.map(({ id, href }) => ({ id, href })), [
    { id: 'fix-now', href: '/consent?tab=overview' },
    { id: 'publish-without-banner', href: '/consent?tab=rules&intent=publish-without-banner' },
  ]);
});
