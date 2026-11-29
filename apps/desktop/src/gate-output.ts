/**
 * What a desktop gate prints of a child's output. Why not just the head: node's test runner puts a
 * failing test's name anywhere in thousands of lines, and its summary at the end, so a passing
 * run's 2,000-character head hid the one line a failed run exists to show (0.1.33 release).
 */
const HEAD_CHARS = 2_000;
const TAIL_CHARS = 4_000;
const MAX_FAILURE_LINES = 40;
/** TAP's `not ok` and the spec reporter's cross, at any indentation. */
const FAILURE_LINE = /^\s*(not ok\b|✖)/;

/**
 * A failed run keeps every failing-test line (up to 40) and the last 4,000 characters; a passing run
 * keeps the first 2,000 characters, as before. Callers still sanitize and redact the result.
 * @complexity O(n) in `text`.
 */
export function gateOutputExcerpt({ text, failed }: { text: string; failed: boolean }, _optional = {}): string {
  if (!failed) return text.slice(0, HEAD_CHARS);
  if (text.length <= HEAD_CHARS + TAIL_CHARS) return text;
  const tail = text.slice(-TAIL_CHARS);
  const failures = text.slice(0, -TAIL_CHARS).split("\n").filter((line) => FAILURE_LINE.test(line)).slice(0, MAX_FAILURE_LINES);
  const header = failures.length === 0 ? "" : `failing lines before the tail:\n${failures.join("\n")}\n`;
  return `${header}… [${text.length - TAIL_CHARS} earlier characters dropped]\n${tail}`;
}
