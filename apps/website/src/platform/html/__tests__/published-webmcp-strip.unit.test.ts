import assert from "node:assert/strict";
import test from "node:test";

import { withoutNativeFormTools } from "../published-webmcp-strip.js";

test("duplicate native form attributes are all removed before a browser can reactivate them", () => {
  const html = '<form TOOLNAME="first" toolname="second" toolname="third" action="/send">'
    + '<input name="email" toolparamtitle="Email" toolparamtitle="Again" '
    + 'toolparamdescription="Address" tooldescription="Send" toolautosubmit></form>';
  assert.equal(withoutNativeFormTools({ html }),
    '<form    action="/send"><input name="email"     ></form>');
});

test("marked scripts and native attributes are removed inside nested template content", () => {
  const html = '<!doctype html><template id="outer"><template id="inner">'
    + '<script data-tovu-webmcp-script>register()</script><form toolname="send" action="/send">'
    + '<input toolparamtitle="Email" name="email"></form></template></template>';
  assert.equal(withoutNativeFormTools({ html }),
    '<!doctype html><template id="outer"><template id="inner"><form  action="/send">'
    + '<input  name="email"></form></template></template>');
});

test("only parsed tool attributes and marked scripts are stripped while lookalike text stays byte exact", () => {
  const html = '<!-- <script data-tovu-webmcp-script>comment</script> -->\n'
    + '<script>const example = \'<form toolname="literal">\';</script>\n'
    + '<textarea><form toolname="text"></textarea>\n'
    + '<form data-toolname="keep" title=\'toolname="copy"\' toolname="remove" action="/send"></form>'
    + '<script data-tovu-webmcp-script-extra>keep()</script>'
    + '<script data-tovu-webmcp-script>remove()</script>';
  assert.equal(withoutNativeFormTools({ html }),
    '<!-- <script data-tovu-webmcp-script>comment</script> -->\n'
    + '<script>const example = \'<form toolname="literal">\';</script>\n'
    + '<textarea><form toolname="text"></textarea>\n'
    + '<form data-toolname="keep" title=\'toolname="copy"\'  action="/send"></form>'
    + '<script data-tovu-webmcp-script-extra>keep()</script>');
});

test("a page with no native tools keeps its original formatting and incomplete HTML", () => {
  const html = '<!DOCTYPE html>\r\n<title>  A &amp; B </title><p class=plain>Unclosed';
  assert.equal(withoutNativeFormTools({ html }), html);
  assert.equal(withoutNativeFormTools({ html: "" }), "");
});

test("foreign namespaced attributes keep their source bytes while native tool attributes are removed", () => {
  const html = '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="/page" toolname="go">'
    + '<text>Read</text></a></svg>';
  assert.equal(withoutNativeFormTools({ html }),
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="/page" ><text>Read</text></a></svg>');
});
