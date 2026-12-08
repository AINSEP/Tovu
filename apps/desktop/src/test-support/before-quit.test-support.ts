import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";

/** Extract the real quit handler and its adjacent helpers without starting Electron. */
export function extractBeforeQuit({ source }: { source: string }, _optional = {}) {
  // Anchor at a line start so comments that mention before-quit do not match.
  const start = source.indexOf('\napp.on("before-quit", ');
  assert.notEqual(start, -1, 'expected an app.on("before-quit", ...) handler in main/index.ts');
  const close = "\n});";
  const end = source.indexOf(close, start);
  assert.notEqual(end, -1, "could not find the end of the before-quit handler");
  const helpersStart = source.indexOf("\nfunction hideAppWhileQuitting(");
  assert.ok(helpersStart >= 0 && helpersStart < start, "expected the quit helpers before the before-quit handler");
  return {
    handler: source.slice(start, end + close.length),
    runnable: stripTypeScriptTypes(source.slice(helpersStart, end + close.length)),
  };
}
