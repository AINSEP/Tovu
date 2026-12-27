# Local UI performance check
Follow [Jini's on-demand recipe](../../../Jini/packages/diagnostics/docs/ui-performance-check.md).
Use a disposable local/staging session with synthetic data only.
Build/publish `@jini-ai/chat` and `@jini-ai/mcp` before consuming the new exports.
In a disposable local `ChatPane` harness, import `createLongTranscriptFixture` from `@jini-ai/chat/testing`.
Seed `initialMessages` with `createLongTranscriptFixture({ turns: 250, toolRowsPerTurn: 15 }, {})`.
Set `toolCallDisplay="show"`; 250 pairs yield 500 messages and 3,750 finished tool rows.
Use the exported DevTools preset and existing agent install planner; Tovu has no launch wiring yet.
Warm up, then trace 50 trusted keys three times; the budget is ≤50 ms per key.
Remove the disposable fixture/draft afterward and keep requested trace artifacts locally.

## Public homepage

The in-memory site seed and the default theme serve the reference homepage.
Run the public home budget integration test with the server test runner.
It checks a 64 KiB ceiling on decoded HTML and reports the actual size.
The initial Cloud run returned 43,430 bytes on Node 24 with one request at
a time. The test also checks that the content read, template evaluation and
response preparation share the request trace. Use the parent request span for
end-to-end attribution. The static-index span includes its own response work.

The byte ceiling applies to the fixture. Adopt wall-clock thresholds after
collecting separate cold and warm samples on a reference runner.
