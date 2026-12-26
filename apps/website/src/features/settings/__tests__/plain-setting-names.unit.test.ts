import assert from "node:assert/strict";
import test from "node:test";
import { plainSettingGroupName, plainSettingName } from "../plain-setting-names.js";

test("built-in settings read as they do on the Settings screens, not as ledger keys", () => {
  assert.equal(plainSettingGroupName({ namespace: "core.execution" }), "Execution mode");
  assert.equal(plainSettingName({ namespace: "core.execution", key: "byok.baseUrl" }), "API address");
  assert.equal(plainSettingName({ namespace: "site.comments", key: "max_depth" }), "Reply depth");
});

test("a setting with no listed name still reads as words", () => {
  assert.equal(plainSettingGroupName({ namespace: "site.photo-gallery" }), "Photo gallery");
  assert.equal(plainSettingName({ namespace: "site.photo-gallery", key: "maxItems.per_page" }), "Max items per page");
  // An inherited object property name is a key like any other, never the property itself.
  assert.equal(plainSettingName({ namespace: "core.site", key: "constructor" }), "Constructor");
});
