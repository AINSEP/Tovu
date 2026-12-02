import assert from "node:assert/strict";
import test from "node:test";

import { withoutVisitorToolMarks } from "./visitor-tool-marks.fixture.js";

test("visitor tool mark fixture preserves null so a missing render cannot become empty markup", () => {
  assert.equal(withoutVisitorToolMarks(null), null);
});

test("visitor tool mark fixture preserves empty and unmarked markup byte for byte", () => {
  assert.equal(withoutVisitorToolMarks(""), "");
  assert.equal(
    withoutVisitorToolMarks(' \n<nav class="main"><a href="/docs">Docs &amp; help</a></nav>\n '),
    ' \n<nav class="main"><a href="/docs">Docs &amp; help</a></nav>\n ',
  );
});

test("visitor tool mark fixture removes all three attributes from every menu control", () => {
  const html = '<nav><a href="/docs" data-toolname="menu_docs" data-tooldescription="Docs" data-tool-action="navigate">Docs</a>'
    + '<button data-tool-action="menu" class="toggle" data-tooldescription="More" data-toolname="submenu_more" type="button">More</button></nav>';

  assert.equal(
    withoutVisitorToolMarks(html),
    '<nav><a href="/docs">Docs</a><button class="toggle" type="button">More</button></nav>',
  );
});

test("visitor tool mark fixture strips empty and escaped attribute values while preserving authored escaping", () => {
  const html = '<a data-toolname="" href="/docs?x=1&amp;y=2" data-tooldescription="A&quot;&lt;b&gt; &amp; &#39;C&#39;" data-tool-action="read">A&quot;&lt;b&gt;</a>';

  assert.equal(
    withoutVisitorToolMarks(html),
    '<a href="/docs?x=1&amp;y=2">A&quot;&lt;b&gt;</a>',
  );
});

test("visitor tool mark fixture leaves raw angle brackets in each visitor attribute visible", () => {
  // Each malformed value stands alone so another attribute cannot mask an overly broad match.
  for (const attribute of ["data-toolname", "data-tooldescription", "data-tool-action"]) {
    for (const value of ["unsafe<value", "unsafe>value"]) {
      const html = `<a href="/docs" ${attribute}="${value}">Docs</a>`;
      assert.equal(withoutVisitorToolMarks(html), html, `${attribute}: ${value}`);
    }
  }
});

test("visitor tool mark fixture preserves attributes outside its exact three-name vocabulary", () => {
  const html = '<a data-tool="keep" data-toolname-extra="keep" data-tooldescription-extra="keep" data-tool-action-extra="keep" data-tool-name="keep" DATA-TOOLNAME="keep" data-toolname="remove" href="/docs">Docs</a>';

  assert.equal(
    withoutVisitorToolMarks(html),
    '<a data-tool="keep" data-toolname-extra="keep" data-tooldescription-extra="keep" data-tool-action-extra="keep" data-tool-name="keep" DATA-TOOLNAME="keep" href="/docs">Docs</a>',
  );
});
