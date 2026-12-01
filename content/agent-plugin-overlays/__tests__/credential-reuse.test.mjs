import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const integrations = [
  'calendly', 'cloudflare', 'commerce', 'composio', 'fly', 'formspree', 'github-pages',
  'github', 'google-forms', 'google-login', 'google-workspace', 'higgsfield-media',
  'meilisearch', 'netlify', 'opentelemetry', 'posthog', 'railway', 'render', 'resend',
  's3-compatible', 'sentry', 'shopify', 'supabase', 'vercel', 'wordpress',
];

for (const plugin of integrations) test(`${plugin}: reuse precedes new-key instructions`, async () => {
  const text = await readFile(new URL(`../${plugin}/GUIDANCE.md`, import.meta.url), 'utf8');
  assert.match(text, /first call `credential_copy_from_project`/);
  assert.match(text, /one approval picker for Shared Keys and keys saved on their other sites of this install/);
  assert.match(text, /Only if nothing fits or they choose \*\*Enter a new key\*\*, open `credential_save` or the plugin’s key card/);
  assert.match(text, /Never tell them to create a new token before they have seen the picker/);
  assert.ok(text.indexOf('credential_copy_from_project') < text.indexOf('credential_save'));
});

test('standalone Fly server instructions offer reuse before secure new-key entry', async () => {
  const text = await readFile(new URL('../fly/host/fly-server.md', import.meta.url), 'utf8');
  assert.match(text, /first call `credential_copy_from_project`/);
  assert.match(text, /only after the reuse picker finds nothing suitable or they choose \*\*Enter a new key\*\*, into `credential_save/);
});


test('deploy to Vercel offers reuse before its Connect Vercel token card', async () => {
  const guidance = await readFile(new URL('../vercel/GUIDANCE.md', import.meta.url), 'utf8');
  const details = guidance.split('## Host details for skills/vercel/SKILL.md')[1].split('## Host operations')[0];
  assert.match(details, /First call `credential_copy_from_project`/);
  assert.match(details, /Only if nothing fits or the person chooses \*\*Enter a new key\*\*, open/);
  assert.match(details, /credential_save \{kind:"plugin-provider",target:"vercel"\}/);
  assert.ok(details.indexOf('credential_copy_from_project') < details.indexOf('token creation'));
});
