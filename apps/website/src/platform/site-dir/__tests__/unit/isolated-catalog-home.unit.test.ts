import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { isolatedCatalogHome, playwrightBrowsersPath } from "../helpers/isolated-catalog-home.js";

test("a test home does not hide the Playwright browser folder", () => {
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH;
  assert.ok(browsers, "the browser folder is pinned before HOME is replaced");
  assert.equal(path.relative(isolatedCatalogHome, path.resolve(browsers)).startsWith(".."), true, "it must not point inside the temporary home");
});

test("the default browser folder is named like Playwright's cache folder", () => {
  assert.equal(path.basename(playwrightBrowsersPath({ home: "/home/runner" })), "ms-playwright");
});
