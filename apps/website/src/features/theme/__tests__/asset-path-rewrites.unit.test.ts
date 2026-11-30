import assert from "node:assert/strict";
import test from "node:test";
import { rewriteThemeAssetPaths } from "../asset-path-rewrites.js";

test("in-place migration rewrites every matching asset prefix and preserves theme-id boundaries", () => {
  const content = '<img src="/theme-assets/shop/images/a.png"><img src="/theme-assets/shop/images/b.png">' +
    '<script src="/theme-assets/shop/js/menu.js"></script><img src="/theme-assets/shop-other/images/a.png">';
  const rules = Object.freeze([
    Object.freeze({ v1Prefix: "images/", v2Prefix: "assets/images/" }),
    Object.freeze({ v1Prefix: "js/", v2Prefix: "scripts/" }),
  ]);
  assert.equal(rewriteThemeAssetPaths({ content, sourceThemeId: "shop", rules }),
    '<img src="/theme-assets/shop/assets/images/a.png"><img src="/theme-assets/shop/assets/images/b.png">' +
    '<script src="/theme-assets/shop/scripts/menu.js"></script><img src="/theme-assets/shop-other/images/a.png">');
});

test("duplication changes the destination theme id only for the supplied rewrite rules", () => {
  const content = '/theme-assets/a.b/assets/hero.png /theme-assets/aXb/assets/hero.png /theme-assets/a.b/css/theme.css';
  assert.equal(rewriteThemeAssetPaths({ content, sourceThemeId: "a.b", rules: [{ v1Prefix: "assets/", v2Prefix: "assets/images/" }] },
    { targetThemeId: "copy" }),
  '/theme-assets/copy/assets/images/hero.png /theme-assets/aXb/assets/hero.png /theme-assets/a.b/css/theme.css');
});

test("an empty migration plan leaves asset text byte-identical even with a destination id", () => {
  const content = '<img src="/theme-assets/source/images/hero.png">';
  assert.equal(rewriteThemeAssetPaths({ content, sourceThemeId: "source", rules: [] }, { targetThemeId: "copy" }), content);
});
