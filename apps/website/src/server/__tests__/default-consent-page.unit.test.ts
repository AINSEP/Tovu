import assert from "node:assert/strict";
import test from "node:test";
import { assertConsentBannerPage, assertDefaultConsentPage } from "./helpers/default-consent-page.js";

// Literal contract fixture: scripts remain inert, and unusual surrounding bytes must survive.
const BEFORE = '<!doctype html><html><head><!-- preserve  spacing -->';
const AFTER = '</head><body><main data-title="A &amp; B">Site</main></body></html>';
const TOKEN = '01234567-89ab-4cde-8fab-0123456789ab';
const BANNER = `<section id="jini-consent" class="jini-consent" data-has-record="false" data-placement="bottom-right" data-reopen="link" aria-label="Cookie preferences"><h2>Your cookie choices</h2><div class="jini-consent-initial"><p>We use necessary cookies to run this site. You can choose whether to allow functional, analytics, and marketing cookies.</p><p>Optional cookies and scripts stay paused until you agree.</p></div><a href="/privacy">Privacy policy</a><form method="post" action="/api/site-consent"><input type="hidden" name="policyVersion" value="1"><input type="hidden" name="gpc" value="0"><input type="checkbox" name="necessary" checked disabled><input type="checkbox" name="functional"><input type="checkbox" name="analytics"><input type="checkbox" name="marketing"><button name="action" value="reject">Reject non-essential</button><button name="action" value="accept">Accept all</button><button name="action" value="do-not-sell">Do Not Sell or Share</button><button name="action" value="save">Save preferences</button><button name="action" value="reject">Reject non-essential</button></form></section>`;
const CSP = `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'; object-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self'; frame-src 'self'; connect-src 'self'">`;
const CONFIG = '<script id="jini-consent-config" type="application/json">{"choices":{"necessary":true,"functional":false,"analytics":false,"marketing":false},"gpcChoices":{"necessary":true,"functional":false,"analytics":false,"marketing":false},"hasRecord":false,"optOut":false,"gpc":false}</script>';
const STYLE = '<style data-jini-consent-style>#jini-consent { display: block; }</style>';
const RUNTIME = `<script data-jini-consent-runtime="${TOKEN}">window.jiniConsent = {};</script>`;
const SETTINGS = '<div data-tovu-consent-settings><a data-jini-consent-open href="#jini-consent">Cookie settings</a></div>';
const HTML = BEFORE + STYLE + CSP + CONFIG + RUNTIME + BANNER + SETTINGS + AFTER;

test('banner validation removes only consent nodes and normalizes only the runtime UUID', () => {
  assert.deepEqual(assertConsentBannerPage({ html: HTML }), {
    contentHtml: BEFORE + AFTER,
    stableHtml: BEFORE + STYLE + CSP + CONFIG + '<script data-jini-consent-runtime="test-runtime">window.jiniConsent = {};</script>' + BANNER + SETTINGS + AFTER,
  });
});

for (const [name, from, to] of [
  ['heading', 'Your cookie choices', 'Choose cookies'],
  ['explanation', 'Optional cookies and scripts stay paused until you agree.', 'Scripts run now.'],
  ['privacy link', 'href="/privacy"', 'href="/other"'],
  ['placement', 'data-placement="bottom-right"', 'data-placement="top-left"'],
  ['form method', 'method="post"', 'method="get"'],
  ['form destination', 'action="/api/site-consent"', 'action="/wrong"'],
  ['policy version', 'name="policyVersion" value="1"', 'name="policyVersion" value="2"'],
  ['necessary locked', 'checked disabled', 'checked'],
  ['optional unchecked', 'name="analytics">', 'name="analytics" checked>'],
  ['button action', 'value="accept"', 'value="reject"'],
  ['resource policy', "object-src 'none'", "object-src 'self'"],
  ['stored choice', '"hasRecord":false', '"hasRecord":true'],
  ['optional denied', '"functional":false', '"functional":true'],
  ['GPC denied', '"gpcChoices":{"necessary":true', '"gpcChoices":{"necessary":false'],
  ['style', '#jini-consent {', '#other {'],
  ['runtime identity', TOKEN, 'not-a-uuid'],
  ['runtime API', 'window.jiniConsent', 'window.other'],
  ['settings target', 'href="#jini-consent"', 'href="#other"'],
  ['settings label', 'Cookie settings', 'Settings'],
] as const) {
  test(`banner validator rejects broken ${name}`, () => {
    assert.throws(() => assertConsentBannerPage({ html: HTML.replace(from, to) }), { name: 'AssertionError', code: 'ERR_ASSERTION' });
  });
}

for (const [name, node] of [['banner', BANNER], ['form', '<form method="post"></form>'], ['CSP', CSP], ['config', CONFIG], ['style', STYLE], ['runtime', RUNTIME], ['settings', SETTINGS]] as const) {
  test(`banner validator rejects duplicate ${name}`, () => {
    const html = name === 'form' ? HTML.replace('</section>', node + '</section>') : HTML + node;
    assert.throws(() => assertConsentBannerPage({ html }), { name: 'AssertionError', code: 'ERR_ASSERTION' });
  });
}

test('default consent validation preserves every original byte', () => {
  assert.deepEqual(assertDefaultConsentPage({ html: BEFORE + AFTER }), { contentHtml: BEFORE + AFTER, stableHtml: BEFORE + AFTER });
});

for (const node of [BANNER, CONFIG, STYLE, '<script src="/_consent/runtime.js"></script>', '<a class="tovu-consent-settings" data-consent-open>Settings</a>']) {
  test(`default consent validator rejects opted-in markup: ${node.slice(0, 45)}`, () => {
    assert.throws(() => assertDefaultConsentPage({ html: BEFORE + node + AFTER }), { name: 'AssertionError', code: 'ERR_ASSERTION' });
  });
}
