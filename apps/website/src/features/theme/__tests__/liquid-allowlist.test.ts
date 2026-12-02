import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ALLOWED_LIQUID_FILTERS, ALLOWED_LIQUID_TAGS, lintLiquidTemplate } from "../liquid-allowlist.js";

/**
 * @file ADR-020 §3 (C6) — certifies the LiquidJS tag/filter allowlist walker
 * that backs both `theme.ts`'s lint-before-publish and `liquid-worker.ts`'s
 * defensive render-time re-check.
 */

function dispatchTemplate(name: "home" | "entry"): string {
  // `dispatch` was archived to `development/fixtures/theme-archive/` (commit 4f6ce56, 2026-08-09) when the templated
  // tier's active theme became `storefront` — same fixture, same "a real theme's real template
  // lints clean" intent, matching the re-point `theme.test.ts` already made for this exact theme.
  return readFileSync(join(process.cwd(), "development", "fixtures", "theme-archive", "dispatch", "templates", `${name}.liquid`), "utf8");
}

test("a clean template with no tags/filters at all reports no violations", () => {
  assert.deepEqual(lintLiquidTemplate({ source: "<p>plain HTML, no Liquid</p>" }), []);
});

test("the live themes/dispatch home template uses only allowed tags/filters", () => {
  assert.deepEqual(lintLiquidTemplate({ source: dispatchTemplate("home") }), []);
});

test("the live themes/dispatch entry template uses only allowed tags/filters", () => {
  assert.deepEqual(lintLiquidTemplate({ source: dispatchTemplate("entry") }), []);
});

test("every tag the dispatch templates actually use is on the allowlist (sanity check on the allowlist itself)", () => {
  for (const tag of ["comment", "render_block", "if", "for", "assign"]) {
    assert.ok(ALLOWED_LIQUID_TAGS.has(tag), `expected "${tag}" to be allowed`);
  }
  for (const filter of ["date", "raw", "plus"]) {
    assert.ok(ALLOWED_LIQUID_FILTERS.has(filter), `expected "${filter}" to be allowed`);
  }
});

test("a filesystem-reading tag (include) is rejected", () => {
  const violations = lintLiquidTemplate({ source: '{% include "partial" %}' });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /disallowed tag "include"/);
});

test("render (LiquidJS's own partial tag, distinct from render_block) is rejected", () => {
  const violations = lintLiquidTemplate({ source: '{% render "partial" %}' });
  assert.match(violations[0], /disallowed tag "render"/);
});

test("layout and block (template-inheritance, also filesystem-backed) are rejected", () => {
  const violations = lintLiquidTemplate({ source: '{% layout "base" %}{% block "content" %}x{% endblock %}' });
  assert.ok(violations.some((v) => /disallowed tag "layout"/.test(v)));
  assert.ok(violations.some((v) => /disallowed tag "block"/.test(v)));
});

test("a disallowed filter is rejected", () => {
  const violations = lintLiquidTemplate({ source: "{{ secret | sha256 }}" });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /disallowed filter "sha256"/);
});

for (const template of [
  "{% if secret %}{{ secret | sha256 }}{% endif %}",
  "{% for post in posts %}{{ post.title | sha256 }}{% endfor %}",
  "{% assign digest = secret | sha256 %}",
  "{{ secret | escape | sha256 }}",
]) {
  test(`a disallowed filter is rejected in this template: ${template}`, () => {
    assert.deepEqual(lintLiquidTemplate({ source: template }), ['disallowed filter "sha256"']);
  });
}

test("a dynamic-expression filter (where_exp) is rejected even though it is a built-in LiquidJS filter", () => {
  const violations = lintLiquidTemplate({ source: '{{ posts | where_exp: "p", "p.title" }}' });
  assert.match(violations[0], /disallowed filter "where_exp"/);
});

test("a disallowed tag inside an if/for body is still caught (nested AST walk, not just top level)", () => {
  const violations = lintLiquidTemplate({ source: '{% for post in posts %}{% if post.slug %}{% include "leak" %}{% endif %}{% endfor %}' });
  assert.ok(violations.some((v) => /disallowed tag "include"/.test(v)));
});

test("a disallowed tag smuggled via the {% liquid %} multi-statement shorthand is still caught", () => {
  const violations = lintLiquidTemplate({ source: '{% liquid\ninclude "leak"\nassign x = 1\n%}' });
  assert.ok(violations.some((v) => /disallowed tag "include"/.test(v)));
});

test("a Liquid syntax error is reported as a violation message rather than thrown", () => {
  const violations = lintLiquidTemplate({ source: "{% if unterminated %}" });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /Liquid syntax error/);
});

test("walking a template that contains include/render never touches the real filesystem during lint (partials=false)", () => {
  // If the walker ever flipped `partials` to true, this would attempt to read
  // a real file named "/etc/hosts" relative to the process cwd and throw a
  // filesystem error instead of cleanly reporting the disallowed tag.
  const violations = lintLiquidTemplate({ source: '{% include "/etc/hosts" %}{% render "/etc/hosts" %}' });
  assert.deepEqual(
    violations.sort(),
    ['disallowed tag "include"', 'disallowed tag "render"'].sort()
  );
});

// ---------------------------------------------------------------------------
// A `for` loop over a literal numeric range needs no disallowed tag/filter —
// `for` itself is allowlisted. Verified empirically (outside this suite,
// documented in the Programmer handoff) that LiquidJS eagerly materializes
// the *entire* range into a real JS array before iterating, and that a
// single allocation request that large can crash the *whole* Node process
// with a fatal V8 OOM even inside a `resourceLimits`-capped worker thread —
// `resourceLimits` only protects against gradual heap growth via GC
// callbacks, not a one-shot allocation that already exceeds budget. This is
// the static guard that closes that gap for literal ranges.
// ---------------------------------------------------------------------------

test("a for-loop over a huge literal numeric range is rejected", () => {
  const violations = lintLiquidTemplate({ source: "{% for i in (1..2000000000) %}{{ i }}{% endfor %}" });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /for-loop range \(1\.\.2000000000\) exceeds the maximum allowed span/);
});

test("a for-loop over a small literal numeric range is allowed", () => {
  assert.deepEqual(lintLiquidTemplate({ source: "{% for i in (1..100) %}{{ i }}{% endfor %}" }), []);
});

test("a for-loop over an array/variable (not a literal range) is never flagged by the range-span guard, regardless of the array's real size", () => {
  // `posts` here is just an identifier, not a `(a..b)` range literal — the
  // guard only inspects RangeToken collections. This is the shape every
  // real theme actually uses (themes/dispatch: `for post in posts`).
  assert.deepEqual(lintLiquidTemplate({ source: "{% for post in posts %}{{ post.title }}{% endfor %}" }), []);
});

test("an oversized range nested inside an if/for body is still caught (nested AST walk, not just top level)", () => {
  const violations = lintLiquidTemplate({ source: '{% for post in posts %}{% if post.slug %}{% for i in (1..2000000000) %}{{ i }}{% endfor %}{% endif %}{% endfor %}' });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /for-loop range \(1\.\.2000000000\)/);
});

for (const [lhs, rhs, expected] of [
  [1, 1_000_000, []],
  [1, 1_000_001, []],
  [1, 1_000_002, ['for-loop range (1..1000002) exceeds the maximum allowed span of 1000000']],
  [1_000_002, 1, ['for-loop range (1000002..1) exceeds the maximum allowed span of 1000000']],
] as const) {
  test(`literal range (${lhs}..${rhs}) enforces the span limit in either direction`, () => {
    // Lint only: rendering these ranges would allocate a large array.
    assert.deepEqual(lintLiquidTemplate({ source: `{% for i in (${lhs}..${rhs}) %}{{ i }}{% endfor %}` }), expected);
  });
}

for (const range of ["start..1000002", "1..finish"]) {
  test(`a dynamic range (${range}) is not mistaken for an oversized literal`, () => {
    assert.deepEqual(lintLiquidTemplate({ source: `{% for i in (${range}) %}{{ i }}{% endfor %}` }), []);
  });
}

test("comments, raw text and string literals cannot masquerade as disallowed Liquid syntax", () => {
  const source = '{% comment %}{% include "private" %}{{ value | sha256 }}{% endcomment %}' +
    '{% raw %}{% render "private" %}{{ value | hmac_sha256 }}{% endraw %}' +
    '{{ "sha256" | escape }}{% render_block component: "tovu/site-header", compact: true %}';
  assert.deepEqual(lintLiquidTemplate({ source }), []);
});
