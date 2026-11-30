/** F9 (Stryker L15 desktop-i18n 73 %: 23 per-locale rows could be emptied): the existing locale test
 * compared nested copy OBJECTS with notEqual, which two fresh objects always pass. This compares
 * every LEAF string, so an emptied row (all leaves undefined) fails. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopCopy } from './desktop-i18n.ts';

const LOCALES = ['es', 'de', 'it', 'zh-CN', 'zh-TW', 'ar', 'fa', 'ru', 'ja', 'id', 'pt-BR', 'ko', 'pl', 'hu', 'fr', 'uk', 'tr', 'th', 'hi', 'ur', 'bn'];

function leaves(value: unknown, prefix = ''): [string, unknown][] {
  if (typeof value !== 'object' || value === null) return [[prefix, value]];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
}

test('every leaf string is non-empty in English and translated (different) in every other locale', () => {
  const english = new Map(leaves(desktopCopy({ locale: 'en' })));
  // T01 adds database open, legacy import, site-view, sharing and geometry save errors to the original 25 leaves.
  assert.equal(english.size, 30);
  assert.deepEqual([...english.keys()].filter(path => path.startsWith('appDatabase.')),
    ['appDatabase.open', 'appDatabase.import', 'appDatabase.saveSiteViews', 'appDatabase.saveSharing', 'appDatabase.saveWindowBounds']);
  for (const [path, text] of english) assert.ok(typeof text === 'string' && text.trim() !== '', `en.${path}`);
  for (const locale of LOCALES) {
    const copy = leaves(desktopCopy({ locale }));
    assert.deepEqual(copy.map(([path]) => path), [...english.keys()], locale);
    for (const [path, text] of copy) {
      assert.ok(typeof text === 'string' && text.trim() !== '', `${locale}.${path} is empty`);
      assert.notEqual(text, english.get(path), `${locale}.${path} is untranslated`);
    }
  }
});

test('locale lookup: case-insensitive exact key, underscore spelling, region fallback, and en for anything unknown', () => {
  const zhTW = desktopCopy({ locale: 'zh-TW' }).siteErrors.invalid;
  for (const locale of ['ZH-tw', 'zh_TW', 'zh-HK', 'zh-Hant-TW']) assert.equal(desktopCopy({ locale }).siteErrors.invalid, zhTW, locale);
  assert.equal(desktopCopy({ locale: 'zh' }).siteErrors.invalid, desktopCopy({ locale: 'zh-CN' }).siteErrors.invalid);
  assert.equal(desktopCopy({ locale: 'pt_br' }).siteErrors.invalid, desktopCopy({ locale: 'pt-BR' }).siteErrors.invalid);
  assert.equal(desktopCopy({ locale: 'fr-CA' }).siteErrors.empty, desktopCopy({ locale: 'fr' }).siteErrors.empty);
  for (const locale of ['', 'xx', 'xx-YY']) assert.deepEqual(desktopCopy({ locale }), desktopCopy({ locale: 'en' }), JSON.stringify(locale));
});

test('pt-PT (a region the copy has no row for) falls back to the pt-BR copy, not English', () => {
  // The bare base-key fallback turned 'pt-PT' into 'pt', which has no row, so Portuguese users got English.
  const ptPT = desktopCopy({ locale: 'pt-PT' });
  assert.deepEqual(ptPT, desktopCopy({ locale: 'pt-BR' }));
  assert.notDeepEqual(ptPT, desktopCopy({ locale: 'en' }));
  assert.equal(ptPT.settings, 'Configurações');
  assert.equal(ptPT.automaticUpdates, 'Atualizar Tovu automaticamente');
  assert.deepEqual(desktopCopy({ locale: 'pt' }), desktopCopy({ locale: 'pt-BR' }));
});

test('every locale preserves each interpolation exactly once and does not introduce unknown placeholders', () => {
  const expected = new Map([
    ['stopConfirm.title', ['{name}']], ['stopConfirm.otherBody', ['{app}']],
    ['lastWindowQuit.quitMany', ['{count}']], ['lastWindowQuit.keepsMany', ['{count}']],
    ['tabClose.stopToo', ['{name}']],
  ]);
  for (const locale of ['en', ...LOCALES]) {
    const copy = new Map(leaves(desktopCopy({ locale })));
    for (const path of expected.keys()) assert.equal(copy.has(path), true, `${locale}.${path}`);
    for (const [path, text] of copy) {
      assert.equal(typeof text, 'string', `${locale}.${path}`);
      assert.deepEqual(String(text).match(/\{[^{}]+\}/g) ?? [], expected.get(path) ?? [], `${locale}.${path}`);
    }
  }
});
