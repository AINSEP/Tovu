import assert from "node:assert/strict";
import test from "node:test";
import { findUnrewrittenAssetPaths, formatTokenCss, rewriteAssetPaths, tokenStylesheetSentinel } from "../static-asset-contract.js";

test("the token stylesheet sentinel defaults to v1 and selects the exact v2 link only for apiVersion 2", () => {
  assert.equal(tokenStylesheetSentinel(), '<link rel="stylesheet" href="../css/styles.css" />');
  assert.equal(tokenStylesheetSentinel({}, {}), '<link rel="stylesheet" href="../css/styles.css" />');
  assert.equal(tokenStylesheetSentinel({}, { apiVersion: 2 }), '<link rel="stylesheet" href="../css/theme.css" />');
});

test("default asset rewriting preserves both quote styles and leaves unrelated URLs intact", () => {
  const html = '<link href="../css/a.css"><link href=\'../css/b.css\'>' +
    '<script src="../js/a.js"></script><script src=\'../js/b.js\'></script>' +
    '<script src="../scripts/v2.js"></script><img src="../images/hero.png"><a href="/about">About</a>';
  assert.equal(rewriteAssetPaths({ html, themeId: "custom-theme" }),
    '<link href="/theme-assets/custom-theme/css/a.css"><link href=\'/theme-assets/custom-theme/css/b.css\'>' +
    '<script src="/theme-assets/custom-theme/js/a.js"></script><script src=\'/theme-assets/custom-theme/js/b.js\'></script>' +
    '<script src="../scripts/v2.js"></script><img src="../images/hero.png"><a href="/about">About</a>');
});

test("v2 asset rewriting uses scripts for both quote styles and leaves legacy js for the residual detector", () => {
  const html = '<link href=\'../css/theme.css\'><script src="../scripts/main.js"></script>' +
    '<script src=\'../scripts/vendor/menu.js\'></script><script src="../js/legacy.js"></script>';
  const rewritten = rewriteAssetPaths({ html, themeId: "variant" }, { apiVersion: 2 });
  assert.equal(rewritten, '<link href=\'/theme-assets/variant/css/theme.css\'><script src="/theme-assets/variant/scripts/main.js"></script>' +
    '<script src=\'/theme-assets/variant/scripts/vendor/menu.js\'></script><script src="../js/legacy.js"></script>');
  assert.deepEqual(findUnrewrittenAssetPaths({ html: rewritten }, { apiVersion: 2 }), ['src="../js/']);
});

test("residual detection reports only version-relevant attributes, including unquoted and spaced values, on every call", () => {
  const html = '<p>../css/ and ../js/ are prose</p><link href = \'../css/unusual.css\'>' +
    '<script src=../js/legacy.js></script><script src = "../scripts/new.js"></script>';
  assert.deepEqual(findUnrewrittenAssetPaths({ html }), ["href = '../css/", "src=../js/"]);
  assert.deepEqual(findUnrewrittenAssetPaths({ html }, { apiVersion: 2 }), ["href = '../css/", "src=../js/", 'src = "../scripts/']);
  assert.deepEqual(findUnrewrittenAssetPaths({ html }), ["href = '../css/", "src=../js/"]);
  assert.deepEqual(findUnrewrittenAssetPaths({ html: '<p>../css/</p><script src="/assets/app.js"></script>' }), []);
});

test("a token value cannot close the style element the token CSS is inlined into", () => {
  const css = formatTokenCss({
    darkEntries: [["--quote", '"</style><p>out</p>"']],
    lightEntries: [["--quote", '"</STYLE >"']],
  });
  assert.equal(css,
    ':root {\n  --quote: "<\\/style><p>out</p>";\n}\n:root[data-theme="light"] {\n  --quote: "<\\/STYLE >";\n}');
});
