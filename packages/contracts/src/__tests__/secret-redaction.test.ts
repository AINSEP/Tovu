import assert from "node:assert/strict";
import { posix } from "node:path";
import test from "node:test";
import { redactLocalText } from "@jini-ai/observability/local-text";
// Consumers resolve this export to dist; exercise that runtime boundary as well as source below.
import {
  redactSecretShapes as redactPackageSecrets,
  TOVU_ERROR_REDACTION_OPTIONS,
} from "@tovu/contracts/secret-redaction";
import { redactSecretShapes } from "../secret-redaction.js";

test("application-key redaction keeps both public handles, removes both secret tails, and is idempotent", () => {
  const first = "tovu_ak_0123456789ab.";
  const second = "tovu_ak_abcdef012345.";
  const input = `Retry ${first}${"a1-b_".repeat(5)} and ${second}${"k_9z-".repeat(5)} at /srv/site`;
  const output = "Retry tovu_ak_0123456789ab.[REDACTED:tovu_api_key] and tovu_ak_abcdef012345.[REDACTED:tovu_api_key] at /srv/site";
  for (const options of [{}, { vendorOnly: true }]) {
    assert.deepEqual(redactSecretShapes({ text: input }, options), { text: output, redactions: 2 });
    assert.deepEqual(redactSecretShapes({ text: output }, options), { text: output, redactions: 0 });
  }
});

test("code-aware mode redacts a short secret assigned as a source literal without redacting a neighboring label", () => {
  const text = 'const password = "apricotjam"; const label = "spring";';
  assert.deepEqual(redactSecretShapes({ text }, { codeAware: true }), {
    text: 'const password = "[REDACTED:labeled_secret]"; const label = "spring";',
    redactions: 1,
  });
  assert.deepEqual(redactSecretShapes({ text }, { vendorOnly: true }), { text, redactions: 0 });
});

test("package defaults redact credentials while preserving failure diagnostics", () => {
  const text = "fs_read_file EACCES: password=apricotjam; Authorization: Bearer abc123xyz; " +
    "at /srv/site/private.key 10.0.4.7:443 [::1] host.example ada@example.org " +
    "2026-11-29T12:34:56Z error-42; password: must be at least 8 characters";
  const expected = {
    text: "fs_read_file EACCES: password=[REDACTED:labeled_secret]; Authorization: Bearer [REDACTED:auth_header]; " +
      "at /srv/site/private.key 10.0.4.7:443 [::1] host.example ada@example.org " +
      "2026-11-29T12:34:56Z error-42; password: must be at least 8 characters",
    redactions: 2,
  };
  assert.deepEqual(redactPackageSecrets({ text }), expected);
  assert.deepEqual(redactPackageSecrets({ text }, {}), expected);
  assert.deepEqual(redactPackageSecrets({ text }, { codeAware: false, vendorOnly: false }), expected);
});

test("package application-key redaction is global, repeatable and idempotent", () => {
  const text = "first tovu_ak_0123456789ab.aB0_-aB0_-aB0_-aB0_-; " +
    "second tovu_ak_abcdef012345.Z9_-qZ9_-qZ9_-qZ9_-qZ; " +
    "third tovu_ak_9876543210fe.aB0_-aB0_-aB0_-aB0_-aB0_-";
  const expected = {
    text: "first tovu_ak_0123456789ab.[REDACTED:tovu_api_key]; " +
      "second tovu_ak_abcdef012345.[REDACTED:tovu_api_key]; " +
      "third tovu_ak_9876543210fe.[REDACTED:tovu_api_key]",
    redactions: 3,
  };
  assert.deepEqual(redactPackageSecrets({ text }), expected);
  assert.deepEqual(redactPackageSecrets({ text }), expected);
  assert.deepEqual(redactPackageSecrets({ text: expected.text }), { text: expected.text, redactions: 0 });
});

for (const { name, text } of [
  { name: "an empty tail", text: "tovu_ak_0123456789ab." },
  { name: "a 19-character tail", text: "tovu_ak_0123456789ab.aB0_-aB0_-aB0_-aB0_" },
  { name: "an 11-digit handle", text: "tovu_ak_0123456789a.aB0_-aB0_-aB0_-aB0_-" },
  { name: "a 13-digit handle", text: "tovu_ak_0123456789abc.aB0_-aB0_-aB0_-aB0_-" },
  { name: "a non-hex handle", text: "tovu_ak_0123456789ag.aB0_-aB0_-aB0_-aB0_-" },
  { name: "an uppercase handle", text: "tovu_ak_ABCDEF012345.aB0_-aB0_-aB0_-aB0_-" },
  { name: "an uppercase prefix", text: "TOVU_AK_0123456789ab.aB0_-aB0_-aB0_-aB0_-" },
  { name: "a missing dot", text: "tovu_ak_0123456789ab:aB0_-aB0_-aB0_-aB0_-" },
  { name: "a space interrupting the tail", text: "tovu_ak_0123456789ab.aB0_-aB0_- aB0_-aB0_-" },
]) {
  test(`package redaction preserves a non-key with ${name}`, () => {
    assert.deepEqual(redactPackageSecrets({ text }), { text, redactions: 0 });
  });
}

test("package code-aware option protects source literals, keeps application-key policy and yields to vendor-only mode", () => {
  const text = 'const password = "apricotjam"; const label = "spring"; ' +
    'const value = "tovu_ak_0123456789ab.aB0_-aB0_-aB0_-aB0_-";';
  assert.deepEqual(redactPackageSecrets({ text }, { codeAware: true }), {
    text: 'const password = "[REDACTED:labeled_secret]"; const label = "spring"; ' +
      'const value = "tovu_ak_0123456789ab.[REDACTED:tovu_api_key]";',
    redactions: 2,
  });
  assert.deepEqual(redactPackageSecrets({ text }, { codeAware: false }), {
    text: 'const password = "[REDACTED:labeled_secret]"; const label = "spring"; ' +
      'const value = "tovu_ak_0123456789ab.[REDACTED:tovu_api_key]";',
    redactions: 2,
  });
  assert.deepEqual(redactPackageSecrets({ text }, { codeAware: true, vendorOnly: true }), {
    text: 'const password = "apricotjam"; const label = "spring"; ' +
      'const value = "tovu_ak_0123456789ab.[REDACTED:tovu_api_key]";',
    redactions: 1,
  });
});

test("package vendor-only option preserves labeled text without losing application-key protection", () => {
  const text = "password=apricotjam; tovu_ak_0123456789ab.aB0_-aB0_-aB0_-aB0_-";
  assert.deepEqual(redactPackageSecrets({ text }, { vendorOnly: true }), {
    text: "password=apricotjam; tovu_ak_0123456789ab.[REDACTED:tovu_api_key]",
    redactions: 1,
  });
  assert.deepEqual(redactPackageSecrets({ text }, { vendorOnly: false }), {
    text: "password=[REDACTED:labeled_secret]; tovu_ak_0123456789ab.[REDACTED:tovu_api_key]",
    redactions: 2,
  });
});

test("package redaction returns empty input unchanged with zero replacements in every mode", () => {
  assert.deepEqual(redactPackageSecrets({ text: "" }), { text: "", redactions: 0 });
  assert.deepEqual(redactPackageSecrets({ text: "" }, { codeAware: true }), { text: "", redactions: 0 });
  assert.deepEqual(redactPackageSecrets({ text: "" }, { vendorOnly: true }), { text: "", redactions: 0 });
});

test("package error options redact only application-key tails in the diagnostics consumer", () => {
  assert.deepEqual(TOVU_ERROR_REDACTION_OPTIONS, {
    extraPatterns: [{ name: "tovu_api_key", regex: /(?<=tovu_ak_[0-9a-f]{12}\.)[A-Za-z0-9_-]{20,}/g }],
  });
  const text = "key tovu_ak_0123456789ab.aB0_-aB0_-aB0_-aB0_- at /srv/site; " +
    "key tovu_ak_abcdef012345.Z9_-qZ9_-qZ9_-qZ9_-qZ";
  const expected = "key tovu_ak_0123456789ab.[REDACTED] at /srv/site; " +
    "key tovu_ak_abcdef012345.[REDACTED]";
  // Pin the path flavour and home so local-text cannot read host-specific defaults.
  const options = { ...TOVU_ERROR_REDACTION_OPTIONS, homeDir: "/redaction-fixture-home", platformPath: posix };
  assert.equal(redactLocalText({ text }, options), expected);
  assert.equal(redactLocalText({ text: expected }, options), expected);
});
