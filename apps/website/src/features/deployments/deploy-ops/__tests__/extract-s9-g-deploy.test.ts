import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fingerprintSiteKeyHex, parseSiteKeyHex } from "@jini-ai/platform/secrets";
import { recordDeployOps, S9_SITE_KEY, S9_PLAIN } from './extract-s9-g-deploy.support.js';

test('G-deploy real-tool results, card bytes, history, and I/O counts equal the immutable pre-seam recording', async () => {
  const text = readFileSync(new URL('./fixtures/extract-s9/recordings.json', import.meta.url), 'utf8');
  // Re-pinned once (combine-6): the only change is Jini's history-failure log line gaining the error
  // class label (log-safety); results, card bytes, history and I/O counts are byte-identical.
  // Re-pinned for bbf55aba (Jini 0.7.15 raised the approval wait to 30 minutes): the only change is each
  // confirmation card's expires-at, 12:05 to 12:31 on the fixed clock.
  assert.equal(createHash('sha256').update(text).digest('hex'), '9898f178373307c3d416a10f34f71f9a4d231f740bbd89084df5c7e2f1fe8698');
  const actual = await recordDeployOps();
  assert.equal(JSON.stringify(actual, null, 2) + '\n', text);
  const site = parseSiteKeyHex({ raw: S9_SITE_KEY }); assert.ok(site.ok);
  const created = actual.cases.create!.result as { fingerprint: string; fingerprintKind: string };
  assert.deepEqual({ fingerprint: created.fingerprint, fingerprintKind: created.fingerprintKind }, { fingerprint: fingerprintSiteKeyHex({ hex: site.hex }), fingerprintKind: 'site-key' });
  const plain = actual.cases.plain!.result as { fingerprint: string; fingerprintKind: string };
  assert.deepEqual({ fingerprint: plain.fingerprint, fingerprintKind: plain.fingerprintKind }, { fingerprint: createHash('sha256').update(S9_PLAIN, 'utf8').digest('hex').slice(0, 12), fingerprintKind: 'sha256' });
});
