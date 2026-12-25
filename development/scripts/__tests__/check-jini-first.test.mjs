import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPlacementMatches } from '../check-jini-first.mjs';

test('matches generic path tokens, plurals and camel case', () => {
  assert.deepEqual(findPlacementMatches({
    path: 'apps/admin/src/charts/pushToTalk.ts',
    source: '',
  }), [
    { pattern: 'push-to-talk', packageName: '@jini-ai/voice' },
    { pattern: 'chart', packageName: '@jini-ai/ui/interactive-ui' },
  ]);
});

test('matches module specifiers in static imports, re-exports, dynamic imports and require', () => {
  assert.deepEqual(findPlacementMatches({
    path: 'packages/ui/src/panel.ts',
    source: [
      'import type { Scheduler } from "../scheduler";',
      'import "slack";',
      'export { read } from "./attachment_reader";',
      'const client = import("./mcp-client");',
      'const oauth = require("@jini-ai/oauth");',
    ].join('\n'),
  }), [
    { pattern: 'oauth', packageName: '@jini-ai/oauth' },
    { pattern: 'scheduler', packageName: '@jini-ai/daemon/scheduler' },
    { pattern: 'slack', packageName: '@jini-ai/integrations' },
    { pattern: 'mcp-client', packageName: '@jini-ai/mcp' },
    { pattern: 'attachment-reader', packageName: '@jini-ai/file-processor' },
  ]);
});

test('ignores embedded substrings, symbol names, comments and ordinary strings', () => {
  assert.deepEqual(findPlacementMatches({
    path: 'apps/admin/src/chronology/flowchart.ts',
    source: [
      'import { Calendar } from "./local";',
      '// import "./notion";',
      '/* export * from "./gmail"; */',
      "const note = \"import('./voice')\";",
    ].join('\n'),
  }), []);
});
