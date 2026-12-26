import assert from "node:assert/strict";
import { test } from "node:test";
import { describeRedactedError } from "./describe-redacted-error.ts";

test("a message follows the label with local paths and credentials masked", () => {
  const err = Object.assign(
    new Error("ENOENT: no such file, open /Users/ada/Library/tovu/key.json with tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"),
    { code: "ENOENT" },
  );
  const line = describeRedactedError({ err });
  assert.match(line, /^Error\(ENOENT\): ENOENT: no such file, open /);
  assert.doesNotMatch(line, /ada|Library\/tovu\/key\.json|SECRETSECRETSECRETSECRET/);
});

test("the caller's own masker runs on the message", () => {
  const line = describeRedactedError({ err: new Error("token site-capability-value was refused") }, {
    redact: ({ text }) => text.replace("site-capability-value", "[site]"),
  });
  assert.match(line, /token \[site\] was refused$/);
  assert.doesNotMatch(line, /site-capability-value/);
});

test("a secret that crosses the length limit is masked before the message is cut", () => {
  const secret = "tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET";
  const line = describeRedactedError({ err: new Error(`${"x".repeat(480)} ${secret}`) });
  assert.doesNotMatch(line, /SECRET/);
  assert.ok(line.length <= 520, "the message is cut to a short length");
});

test("a value that is not an Error, or whose message is a getter, adds no message", () => {
  assert.doesNotMatch(describeRedactedError({ err: "just a string with /Users/ada/secret" }), /ada/);
  let read = false;
  const hostile = new Error("inner");
  Object.defineProperty(hostile, "message", { get: () => { read = true; return "from the getter"; } });
  const line = describeRedactedError({ err: hostile });
  assert.equal(read, false);
  assert.doesNotMatch(line, /from the getter/);
});
