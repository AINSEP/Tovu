import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * @file Source guard: no file under `apps/website/src` may contain a raw bidirectional-text control
 * character (U+200E-200F, U+202A-202E, U+2066-2069). They are invisible in a diff, so a filter that
 * names them must spell them as `\u` escapes: a raw one cannot be reviewed by eye, and an editor or
 * formatter that drops it changes the filter with nothing a person can read (security review A1-F1).
 * This file spells every code point as an escape for the same reason.
 */

const SCAN_ROOT = path.resolve(import.meta.dirname, "..");
const RAW_BIDI_CONTROL = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist"]);

/** Every file under `dir`, depth first. */
function listFiles({ dir }: { dir: string }, _options = {}): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : listFiles({ dir: path.join(dir, entry.name) });
    return entry.isFile() ? [path.join(dir, entry.name)] : [];
  });
}

/** `file:line:column U+XXXX` for each raw control in `text`. */
function rawBidiControls({ file, text }: { file: string; text: string }, _options = {}): string[] {
  return [...text.matchAll(RAW_BIDI_CONTROL)].map((match) => {
    const before = text.slice(0, match.index).split("\n");
    const codePoint = match[0].codePointAt(0)!.toString(16).toUpperCase();
    return `${path.relative(SCAN_ROOT, file)}:${before.length}:${before.at(-1)!.length + 1} U+${codePoint}`;
  });
}

test("the scanner reports each raw bidi control with its position", () => {
  const text = `ok\nab${String.fromCodePoint(0x202e)}c${String.fromCodePoint(0x2066)}`;
  assert.deepEqual(rawBidiControls({ file: path.join(SCAN_ROOT, "x.ts"), text }), ["x.ts:2:3 U+202E", "x.ts:2:5 U+2066"]);
  assert.deepEqual(rawBidiControls({ file: path.join(SCAN_ROOT, "x.ts"), text: String.raw`/[\u200e\u202a-\u202e]/` }), []);
});

test("the bidi scanner reaches nested files but excludes dependencies, output and symlinks", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-bidi-tree-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ["nested", "node_modules", "dist"]) fs.mkdirSync(path.join(dir, name));
  const nested = path.join(dir, "nested", "payload.txt");
  fs.writeFileSync(nested, String.fromCodePoint(0x202e));
  fs.writeFileSync(path.join(dir, "entry.ts"), "plain text");
  fs.writeFileSync(path.join(dir, "node_modules", "ignored.ts"), String.fromCodePoint(0x200f));
  fs.writeFileSync(path.join(dir, "dist", "ignored.js"), String.fromCodePoint(0x2069));
  fs.symlinkSync(nested, path.join(dir, "linked.txt"));
  fs.symlinkSync(path.join(dir, "nested"), path.join(dir, "linked-directory"), "dir");
  const files = listFiles({ dir }).sort();
  assert.deepEqual(files, [path.join(dir, "entry.ts"), nested].sort());
  assert.deepEqual(files.flatMap((file) => rawBidiControls({ file, text: fs.readFileSync(file, "utf8") })), [
    `${path.relative(SCAN_ROOT, nested)}:1:1 U+202E`,
  ]);
});

test("the bidi scanner reports every prohibited code point and allows adjacent Unicode", () => {
  const file = path.join(SCAN_ROOT, "unicode.txt");
  const text = String.fromCodePoint(0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069);
  assert.deepEqual(rawBidiControls({ file, text }), [
    "unicode.txt:1:1 U+200E", "unicode.txt:1:2 U+200F", "unicode.txt:1:3 U+202A",
    "unicode.txt:1:4 U+202B", "unicode.txt:1:5 U+202C", "unicode.txt:1:6 U+202D",
    "unicode.txt:1:7 U+202E", "unicode.txt:1:8 U+2066", "unicode.txt:1:9 U+2067",
    "unicode.txt:1:10 U+2068", "unicode.txt:1:11 U+2069",
  ]);
  assert.deepEqual(rawBidiControls({ file, text: String.fromCodePoint(0x200d, 0x2010, 0x2029, 0x202f, 0x2065, 0x206a) + "שלום" }), []);
});

test("no file under apps/website/src contains a raw bidi control character", () => {
  const files = listFiles({ dir: SCAN_ROOT });
  assert.ok(files.length > 1000, `the scan must reach the whole source tree, found ${files.length} files`);
  const found = files.flatMap((file) => rawBidiControls({ file, text: fs.readFileSync(file, "utf8") }));
  assert.deepEqual(found, [], "write these as \\u escapes instead of raw characters");
});
