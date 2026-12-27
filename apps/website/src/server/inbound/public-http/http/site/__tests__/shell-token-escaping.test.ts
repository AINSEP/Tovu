import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveProductRoot } from '#src/platform/site-dir/product-root';
import { loadTheme } from '#src/features/theme/theme';
import { pageShell } from '../render/document-shell.js';

test('a theme token value cannot close the page shell style block', () => {
  const themeDir = path.join(resolveProductRoot({}), 'content/themes/templated/storefront');
  const theme = loadTheme({ themeDir, id: 'storefront', source: 'built-in' });
  const html = pageShell({ title: 'Tokens', body: '<p>Body</p>', theme: { ...theme, tokens: { '--quote': '"</STYLE><p>out</p>"' } } });
  assert.doesNotMatch(html, /<\/STYLE><p>out<\/p>/);
  assert.ok(html.includes('--quote: "<\\/STYLE><p>out</p>";'), 'the value still reads the same to CSS');
});
