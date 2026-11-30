import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { dispatchHttpRequest } from '#src/server/__tests__/helpers/in-process-http';
import { portFake } from '#src/server/__tests__/helpers/port-fake';
import { registerPublicNewsletterConfirmRoute } from '../../newsletter-confirm.js';
import { registerPublicNewsletterUnsubscribeRoute } from '../../newsletter-unsubscribe.js';
import type { NewsletterPublicRouteDeps } from '../../newsletter-deps.js';
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

for (const [path, register, title, message] of [
  ['/newsletter/confirm', registerPublicNewsletterConfirmRoute, 'Confirmation link invalid', 'This confirmation link is invalid or has expired. Please request a new one.'],
  ['/newsletter/unsubscribe', registerPublicNewsletterUnsubscribeRoute, 'Unsubscribe link invalid', 'This unsubscribe link is invalid or has expired.'],
] as const) {
  for (const [token, query] of [[undefined, ''], [['first', 'second'], '?token=first&token=second'], [{ nested: 'token' }, '?token[nested]=token']] as const) {
    test(`${path} refuses a missing or ambiguous token (${JSON.stringify(token)}) as HTML`, async () => {
      const app = express();
      register({ errors: createRouteIncidentReporter().errors, app, deps: portFake<NewsletterPublicRouteDeps>({ workspaceId: 'ws', newsletterReady: Promise.resolve(),
        newsletterConfirmationTokenRepo: { findByTokenHash: async () => null },
        clock: { nowIso: () => '2026-10-28T00:00:00.000Z' },
      }) });
      const response = await dispatchHttpRequest({ app, method: 'get', url: `${path}${query}` });
      assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
      assert.deepEqual({ statusCode: response.status, jsonBody: response.body }, { statusCode: 400, jsonBody: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
  <h1>${title}</h1>
  <p>${message}</p>
</body>
</html>` });
    });
  }
  test(`${path} redacts unexpected dependency failures in its HTML error page`, async t => {
    const logs = t.mock.method(console, "error", () => {});
    // The mount's bound route errors are the incident sink (no legacy console line).
    const incidents = createRouteIncidentReporter();
    const app = express();
    register({ errors: incidents.errors, app, deps: portFake<NewsletterPublicRouteDeps>({ workspaceId: 'ws', newsletterReady: Promise.resolve(),
      newsletterConfirmationTokenRepo: { findByTokenHash: async () => { throw new Error('private database path password=NEWSLETTER_CANARY'); } },
      newsletterKeyring: { derive: async () => { throw new Error('private key path password=NEWSLETTER_CANARY'); } },
      clock: { nowIso: () => '2026-10-28T00:00:00.000Z' },
    }) });
    const response = await dispatchHttpRequest({ app, method: 'get', url: `${path}?token=${Buffer.from('{}').toString('base64url')}.signature` });
    const capture = { statusCode: response.status, jsonBody: response.body };
    assert.equal(capture.statusCode, 500);
    assert.match(String(capture.jsonBody), /couldn’t complete/);
    const id = String(capture.jsonBody).match(/Error ID: (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})/)?.[1];
    assert.ok(id);
    assert.equal(logs.mock.calls.length, 0);
    assert.equal(incidents.entries.length, 1);
    assert.ok(JSON.stringify(incidents.entries).includes(id));
    assert.match(JSON.stringify(incidents.entries), /private (?:database|key) path/, "the record keeps the redacted cause");
    assert.doesNotMatch(String(capture.jsonBody) + JSON.stringify(incidents.entries), /NEWSLETTER_CANARY/);
    assert.doesNotMatch(String(capture.jsonBody), /private/);
  });
}
