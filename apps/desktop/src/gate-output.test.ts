import test from "node:test";
import assert from "node:assert/strict";
import { gateOutputExcerpt } from "./gate-output.ts";

// 0.1.33: the gates job printed the first 2,000 characters of a 3,000-line test run, so the one
// failing test's name never reached the CI log and the failure had to be reproduced locally.
test("a failed run keeps every failing test line and the end of the output, wherever they fall", () => {
  const passing = Array.from({ length: 3_000 }, (_, i) => `ok ${i} - passing test ${i}`).join("\n");
  const text = `${passing}\nnot ok 3001 - the desktop host retires its bearer\n${passing}\n# fail 1\n`;
  const excerpt = gateOutputExcerpt({ text, failed: true });
  assert.match(excerpt, /not ok 3001 - the desktop host retires its bearer/);
  assert.match(excerpt, /# fail 1\n?$/);
  assert.ok(excerpt.length < 12_000, `excerpt stays bounded (${excerpt.length})`);
});

test("spec-reporter failure marks count as failing lines too", () => {
  const text = `${"✔ fine\n".repeat(2_000)}✖ src/speech/preload-speech.test.ts (3868ms)\n${"✔ fine\n".repeat(2_000)}`;
  assert.match(gateOutputExcerpt({ text, failed: true }), /✖ src\/speech\/preload-speech\.test\.ts/);
});

test("a passing run keeps the old bounded head", () => {
  const text = "x".repeat(5_000);
  assert.equal(gateOutputExcerpt({ text, failed: false }), "x".repeat(2_000));
});

test("short output is returned whole either way", () => {
  assert.equal(gateOutputExcerpt({ text: "not ok 1 - a\n# fail 1\n", failed: true }), "not ok 1 - a\n# fail 1\n");
});

test("a long failed run with no failing-test lines is just its marked tail", () => {
  const text = `${"a".repeat(7_000)}END`;
  const excerpt = gateOutputExcerpt({ text, failed: true });
  assert.ok(excerpt.startsWith("… [3003 earlier characters dropped]\n"));
  assert.ok(excerpt.endsWith("END"));
});
