import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fingerprintSiteKeyHex, parseSiteKeyHex } from "@jini-ai/platform/secrets";
import { recordDeployOps, S9_SITE_KEY, S9_PLAIN } from './extract-s9-g-deploy.support.js';

test('G-deploy real-tool results, card bytes, history, and I/O counts equal the immutable pre-seam recording', async () => {
  const text = readFileSync(new URL('./fixtures/extract-s9/recordings.json', import.meta.url), 'utf8');
  // Re-pinned twice. combine-6: Jini's history-failure log line gained the error class label (log-safety).
  // Jini 0.7.48: a card's answer deadline (`x-jini-mcp-ui/expires-at`) went from 5 to 31 minutes after the
  // card opens (DEFAULT_SURFACE_IDLE_TTL_MS = the 30-minute approval wait + 60 s), so the card cannot lapse
  // inside core's human decision window. Results, other card bytes, history and I/O counts are unchanged.
  assert.equal(createHash('sha256').update(text).digest('hex'), '9898f178373307c3d416a10f34f71f9a4d231f740bbd89084df5c7e2f1fe8698');
  const actual = await recordDeployOps();
  assert.equal(JSON.stringify(actual, null, 2) + '\n', text);
  const site = parseSiteKeyHex({ raw: S9_SITE_KEY }); assert.ok(site.ok);
  const created = actual.cases.create!.result as { fingerprint: string; fingerprintKind: string };
  assert.deepEqual({ fingerprint: created.fingerprint, fingerprintKind: created.fingerprintKind }, { fingerprint: fingerprintSiteKeyHex({ hex: site.hex }), fingerprintKind: 'site-key' });
  const plain = actual.cases.plain!.result as { fingerprint: string; fingerprintKind: string };
  assert.deepEqual({ fingerprint: plain.fingerprint, fingerprintKind: plain.fingerprintKind }, { fingerprint: createHash('sha256').update(S9_PLAIN, 'utf8').digest('hex').slice(0, 12), fingerprintKind: 'sha256' });
});
