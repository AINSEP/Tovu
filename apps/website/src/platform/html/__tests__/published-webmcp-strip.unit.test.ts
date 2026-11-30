import assert from "node:assert/strict";
import test from "node:test";
import { withoutNativeFormTools } from "../published-webmcp-strip.js";

test("WebMCP opt-out strips tools and marked scripts inside nested templates without rewriting surrounding HTML", () => {
  const html = '<!doctype html><template id="outer"><form toolname="send" action="/send">'
    + '<template id="inner"><input toolparamtitle="Email" toolparamdescription="Reply address" name="email">'
    + '<script data-tovu-webmcp-script>registerTools()</script><script>keep( 1 );</script></template>'
    + '<button toolautosubmit tooldescription="Send now">Send &amp; save</button></form></template>';
  assert.equal(withoutNativeFormTools({ html }),
    '<!doctype html><template id="outer"><form  action="/send">'
    + '<template id="inner"><input   name="email"><script>keep( 1 );</script></template>'
    + '<button  >Send &amp; save</button></form></template>');
});

test("WebMCP opt-out removes duplicate attributes exposed by reparsing, including case variants", () => {
  const html = '<form toolname="first" TOOLNAME="second" tooldescription="summary" action="/send">'
    + '<input toolparamtitle="one" TOOLPARAMTITLE="two" name="email"></form>';
  const stripped = withoutNativeFormTools({ html });
  assert.equal(stripped, '<form    action="/send"><input   name="email"></form>');
  assert.equal(withoutNativeFormTools({ html: stripped }), stripped);
});

test("WebMCP opt-out preserves lookalike names, comments and script text byte for byte", () => {
  const html = '<!-- <form toolname="comment"> -->\n'
    + '<form data-toolname="ordinary" toolname-extra="keep" action="/send"></form>\n'
    + '<script data-tovu-webmcp-script-extra>const sample = \'<form toolname="text">\';</script>\n'
    + '<textarea>toolparamtitle="documentation"</textarea>';
  assert.equal(withoutNativeFormTools({ html }), html);
});
