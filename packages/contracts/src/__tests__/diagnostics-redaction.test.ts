import assert from "node:assert/strict";
import { win32 } from "node:path";
import { test } from "node:test";

// Consumers resolve these exports to dist; keep the shipped entry point covered too.
import {
  independentIncidentError,
  redactedTovuError as redactedPackagedError,
  redactTovuLocalText as redactPackagedLocalText,
} from "@tovu/contracts/diagnostics-redaction";

import { redactedTovuError, redactTovuLocalText } from "../diagnostics-redaction.js";

// A full application key as `mintApiKey` produces it: public handle, dot, secret half.
const SECRET = "Zq9xV2mN4bT7cR1kL8pW3sY6hJ0fD5gA2eU9iO4uQ7w";
const KEY = `tovu_ak_0123456789ab.${SECRET}`;

test("redactedTovuError blanks the secret half of a tovu_ak_ key in message and stack", () => {
  const out = redactedTovuError({ error: new Error(`upstream rejected key ${KEY}`) });
  assert.ok(!out.message.includes(SECRET), out.message);
  assert.ok(!String(out.stack).includes(SECRET));
  // The public handle stays greppable so an operator can find and revoke the key.
  assert.ok(out.message.includes("tovu_ak_0123456789ab."), out.message);
});

test("redactedTovuError blanks a tovu_ak_ key in a non-Error throw", () => {
  assert.ok(!redactedTovuError({ error: `boom ${KEY}` }).message.includes(SECRET));
});

test("redactedTovuError keeps forwarding exact secrets", () => {
  assert.ok(!redactedTovuError({ error: new Error("pw=opensesame-literal") }, { exactSecrets: ["opensesame-literal"] }).message.includes("opensesame-literal"));
});

test("redactTovuLocalText blanks a tovu_ak_ key in child output and masks the home", () => {
  const out = redactTovuLocalText({ text: `stderr: ${KEY} at /home/ada/site` }, { homeDir: "/home/ada" });
  assert.ok(!out.includes(SECRET), out);
  assert.ok(out.includes("tovu_ak_0123456789ab."), out);
  assert.ok(!out.includes("/home/ada"), out);
});

test("packaged local redaction masks every key with omitted or empty options and preserves diagnostic context", () => {
  const text = `stderr: ${KEY}; retry ${KEY}; attempt 2`;
  const expected = "stderr: tovu_ak_0123456789ab.[REDACTED]; retry tovu_ak_0123456789ab.[REDACTED]; attempt 2";

  assert.equal(redactPackagedLocalText({ text }), expected);
  assert.equal(redactPackagedLocalText({ text }, {}), expected);
});

test("packaged local redaction forwards a Windows home and path policy alongside Tovu key redaction", () => {
  const text = `stderr: ${KEY} at R:\\operators\\ada\\site\\worker.js; alias /home/ada/site/worker.js`;
  const options = Object.freeze({ homeDir: "R:\\operators\\ada", platformPath: win32 });

  assert.equal(
    redactPackagedLocalText({ text }, options),
    "stderr: tovu_ak_0123456789ab.[REDACTED] at ~\\site\\worker.js; alias /home/<USER>/site/worker.js",
  );
  assert.equal(options.homeDir, "R:\\operators\\ada");
  assert.strictEqual(options.platformPath, win32);
});

test("packaged error redaction combines exact secrets and Tovu keys without changing the original error", () => {
  const message = `deployment failed for ${KEY}; phrase apricot jam`;
  const stack = `TypeError: ${message}\n    at deploy (/srv/site/worker.js:8:3)`;
  const error = new TypeError(message);
  error.stack = stack;
  const options = Object.freeze({ exactSecrets: Object.freeze(["apricot jam"]) });

  const out = redactedPackagedError({ error }, options);

  assert.notStrictEqual(out, error);
  assert.equal(out.name, "TypeError");
  assert.equal(out.message, "deployment failed for tovu_ak_0123456789ab.[REDACTED:tovu_api_key]; phrase [REDACTED:exact_secret]");
  assert.equal(out.stack, "TypeError: deployment failed for tovu_ak_0123456789ab.[REDACTED:tovu_api_key]; phrase [REDACTED:exact_secret]\n    at deploy (/srv/site/worker.js:8:3)");
  assert.equal(error.message, message);
  assert.equal(error.stack, stack);
  assert.deepEqual(options.exactSecrets, ["apricot jam"]);
});

test("packaged error redaction normalizes thrown text with omitted or empty options and preserves public handles", () => {
  const error = `upstream rejected ${KEY}; operation deploy`;
  const expected = "upstream rejected tovu_ak_0123456789ab.[REDACTED:tovu_api_key]; operation deploy";

  assert.equal(redactedPackagedError({ error }).message, expected);
  assert.equal(redactedPackagedError({ error }, {}).message, expected);
});

test("independent incidents retain the failure message and code on a fresh error", () => {
  const cause = new Error("device unavailable");
  const error = Object.assign(new Error("Unable to write the export.", { cause }), { code: "EIO" });

  const copy = independentIncidentError({ error });

  assert.ok(copy instanceof Error, "Redaction preserves the error type");
  assert.notStrictEqual(copy, error);
  assert.notStrictEqual(copy, independentIncidentError({ error }));
  assert.equal(copy.message, error.message);
  assert.equal(copy.stack, error.stack);
  assert.strictEqual(copy.cause, cause);
  assert.equal(Reflect.get(copy, "code"), "EIO");
});

test("redaction keeps an approved failure code alongside the redacted message", () => {
  const error = Object.assign(new Error(`Unable to write the export for ${KEY}.`), { code: "ENOSPC" });

  const out = redactedPackagedError({ error });

  assert.notStrictEqual(out, error);
  assert.match(out.message, /^Unable to write the export for /);
  assert.ok(!out.message.includes(SECRET), "The redacted error message contains no secret");
  assert.equal(Reflect.get(out, "code"), "ENOSPC");
});

test("redaction does not restore unapproved codes or codes that contain a supplied secret", () => {
  for (const code of [KEY, "ENOSPC"]) {
    const error = Object.assign(new Error(`Unable to write the export for ${KEY}.`), { code });
    const out = redactedPackagedError({ error }, { exactSecrets: ["ENOSPC"] });

    assert.equal(Reflect.get(out, "code"), undefined);
  }
});

test("filtering an unapproved code preserves the redacted aggregate and its cause", () => {
  const failure = Object.assign(
    new AggregateError([new Error(`member ${KEY}`)], "archive failed", { cause: new Error(`cause ${KEY}`) }),
    { code: "UNAPPROVED_CODE" },
  );
  const out = redactedPackagedError({ error: failure });
  assert.ok(out instanceof AggregateError);
  assert.equal(Object.getOwnPropertyDescriptor(out, "code"), undefined);
  assert.equal(out.errors.length, 1);
  assert.equal(out.errors[0].message, "member tovu_ak_0123456789ab.[REDACTED:tovu_api_key]");
  assert.ok(out.cause instanceof Error);
  assert.equal(out.cause.message, "cause tovu_ak_0123456789ab.[REDACTED:tovu_api_key]");
});
