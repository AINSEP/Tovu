/**
 * @file The create-website form's pure rules — `buildCreateProjectInput`, `computeCanCreate` —
 * run against the real functions. Moved from `App.hooks.test.ts` with the split; the
 * hook itself is rendered in `use-create-website-form.hooks.render.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCreateProjectInput, computeCanCreate } from './use-create-website-form.hooks.js';

test('creation selects only the chosen database endpoint and credential without trimming secrets', () => {
  const input = {
    displayName: 'New site', database: 'sqlite' as const, customProviderLabel: ' Neon ',
    supabaseUrl: ' https://db.example ', customConnection: ' postgres://db ',
    supabaseKey: ' supabase secret ', customCredential: ' custom secret ',
  };
  assert.deepEqual(buildCreateProjectInput(input), { displayName: 'New site', database: { kind: 'sqlite' } });
  assert.deepEqual(buildCreateProjectInput({ ...input, database: 'supabase' }), {
    displayName: 'New site', database: { kind: 'supabase', endpoint: 'https://db.example', credential: ' supabase secret ' },
  });
  assert.deepEqual(buildCreateProjectInput({ ...input, database: 'custom' }), {
    displayName: 'New site', database: { kind: 'custom', label: 'Neon', endpoint: 'postgres://db', credential: ' custom secret ' },
  });
  for (const database of ['supabase', 'custom'] as const) {
    assert.deepEqual(buildCreateProjectInput({ ...input, database, customProviderLabel: ' ',
      supabaseUrl: ' ', customConnection: ' ', supabaseKey: '', customCredential: '' }), {
      displayName: 'New site', database: { kind: database },
    });
  }
});

/** Exercise the same SQLite eligibility gate as the form. */
function canCreateSqliteSiteNamed({ name }: { name: string }, _options = {}): boolean {
  return computeCanCreate({ name, database: 'sqlite', supabaseReady: false, customReady: false });
}

test('supabase and custom creation each require their own readiness and a usable name', () => {
  for (const database of ['supabase', 'custom'] as const) {
    for (const supabaseReady of [false, true]) for (const customReady of [false, true]) {
      const input = { name: 'New site', database, supabaseReady, customReady };
      assert.equal(computeCanCreate(input), database === 'supabase' ? supabaseReady : customReady);
      assert.equal(computeCanCreate({ ...input, name: '' }), false);
    }
  }
});

test('SQLite needs nothing but a usable name, whatever the other providers report', () => {
  assert.equal(computeCanCreate({ name: 'Blog', database: 'sqlite', supabaseReady: false, customReady: false }), true);
  assert.equal(computeCanCreate({ name: '', database: 'sqlite', supabaseReady: true, customReady: true }), false);
});

test('plain ASCII names remain eligible', () => {
  for (const name of ['Hello World', 'Corner Bakery!!', '  Trimmed  ']) {
    assert.equal(canCreateSqliteSiteNamed({ name }), true);
  }
});

test('a name with no letters, numbers or combining marks stays ineligible', () => {
  for (const name of ['   ', '!!!', '— …']) assert.equal(canCreateSqliteSiteNamed({ name }), false);
});

test('a non-Latin website name can be created', () => {
  for (const name of ['日本語サイト', 'हिन्दी', 'Ελλάδα', 'Кофейня', 'مقهى']) {
    assert.equal(canCreateSqliteSiteNamed({ name }), true, `${name}: "Create website" must be reachable`);
  }
});

test('Latin names with diacritics remain eligible', () => {
  for (const name of ['Café Münster', 'Łódź Studio']) assert.equal(canCreateSqliteSiteNamed({ name }), true);
});

test('combining marks remain eligible, including a name made only of marks', () => {
  for (const name of ['हिन्दी', '\u0301']) assert.equal(canCreateSqliteSiteNamed({ name }), true);
});

test('surrounding and internal punctuation does not block an otherwise usable name', () => {
  for (const name of ['--a  b--', 'a!!!b']) assert.equal(canCreateSqliteSiteNamed({ name }), true);
});
