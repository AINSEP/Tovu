import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const copy = (tree: string) => new URL(`../../../../../../content/themes/${tree}/tovu-starter/scripts/vendor/lightbox.js`, import.meta.url);
const shipped = copy('static');

test('the starter lightbox keeps an authored larger-file address and fills in only a missing one', () => {
  const dom = new JSDOM('<main><img id="authored" src="/small.jpg" data-kui-lightbox-src="/large.jpg"><img id="plain" src="/photo.jpg"></main>', { runScripts: 'outside-only' });
  dom.window.eval(readFileSync(shipped, 'utf8'));
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  const source = (id: string) => dom.window.document.getElementById(id)!.getAttribute('data-kui-lightbox-src');
  assert.equal(source('authored'), '/large.jpg');
  assert.equal(source('plain'), '/photo.jpg');
  dom.window.close();
});

test('tovu-starter lightbox and its __original-themes__ copy are byte-identical', () => {
  assert.ok(readFileSync(shipped).equals(readFileSync(copy('__original-themes__/static'))));
});
