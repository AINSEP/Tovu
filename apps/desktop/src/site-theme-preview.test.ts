import { bindDesktopSiteFetch } from "./main/boot/site-session-fetch.ts";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import assert from 'node:assert/strict';
import test from 'node:test';
import type { EventSourceFetchInit, FetchLike } from 'eventsource';
import { createSiteThemePreviewSubscriptions, openSiteThemePreviewStream } from './site-theme-preview.ts';

const streamInit: EventSourceFetchInit = {
  signal: new AbortController().signal,
  headers: { Accept: 'text/event-stream' },
  mode: 'cors',
  cache: 'no-store',
  redirect: 'follow',
};

test('one stream per running watched site, live target on restart, and stale callbacks cannot cross lifecycles', () => {
  const targets = new Map<string, { port: number; workspaceId: string; partition: string; lifecycle: object }>();
  const target = (port: number) => ({ port, workspaceId: 'ws', partition: `partition-${port}`, lifecycle: {} });
  targets.set('/a', target(4100)); targets.set('/b', target(4200));
  const opened: { siteDir: string; port: number; closed: boolean; onFrame: (required: { frame: { revision: string; path?: string } }) => void }[] = [];
  const delivered: unknown[] = [];
  const manager = createSiteThemePreviewSubscriptions({ ports: {
    current: ({ siteDir }) => targets.get(siteDir),
    open: ({ siteDir, target, onFrame }) => {
      const stream = { siteDir, port: target.port, onFrame, closed: false }; opened.push(stream);
      return () => { stream.closed = true; };
    },
  } });
  const a = manager.watch({ siteDir: '/a', listener: ({ frame }) => delivered.push(['a', frame]) });
  const a2 = manager.watch({ siteDir: '/a', listener: ({ frame }) => delivered.push(['a2', frame]) });
  const b = manager.watch({ siteDir: '/b', listener: ({ frame }) => delivered.push(['b', frame]) });
  assert.equal(opened.length, 2);
  opened[0]!.onFrame({ frame: { revision: 'one', path: '/about' } });
  opened[0]!.onFrame({ frame: { revision: 'one', path: '/about' } });
  assert.deepEqual(delivered, [['a', { siteDir: '/a', revision: 'one', path: '/about' }], ['a2', { siteDir: '/a', revision: 'one', path: '/about' }]]);
  a(); assert.equal(opened[0]!.closed, false);
  manager.stop({ siteDir: '/a' }); targets.delete('/a');
  opened[0]!.onFrame({ frame: { revision: 'late' } }); assert.equal(delivered.length, 2);
  targets.set('/a', target(4300)); manager.sync({ siteDir: '/a' });
  assert.equal(opened[2]!.port, 4300);
  opened[2]!.onFrame({ frame: { revision: 'restart' } }); assert.equal(delivered.length, 3);
  a2(); assert.equal(opened[2]!.closed, true);
  b(); assert.equal(opened[1]!.closed, true);
  manager.dispose();
});

test('a failed open is recorded and the next lifecycle sync owns exactly one stream', () => {
  let running = false, opens = 0, closes = 0;
  const target = { port: 4000, workspaceId: 'ws', partition: 'own', lifecycle: {} };
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0001'], iso: '2026-11-28T00:00:00Z' });
  const manager = createSiteThemePreviewSubscriptions({ reporter, ports: {
    current: () => running ? target : undefined,
    open: () => { if (++opens === 1) throw new Error('PRIVATE_OPEN'); return () => { closes++; }; },
  } });
  const off = manager.watch({ siteDir: '/a', listener: () => assert.fail('no frames') });
  assert.equal(opens, 0);
  running = true;
  const fault = manager.sync({ siteDir: '/a' });
  assert.equal(fault?.errorId, reports[0]?.context.incidentId);
  assert.equal(reports.length, 1);
  assert.equal(manager.sync({ siteDir: '/a' }), undefined);
  manager.sync({ siteDir: '/a' });
  assert.equal(opens, 2);
  off();
  assert.equal(closes, 1);
});

test('stream uses injected authenticated fetch, passes the live revision on reconnect, and rejects malformed frames', () => {
  const events = new Map<string, (event: { data: string }) => void>();
  const received: unknown[] = [], calls: unknown[] = [];
  let revision: string | undefined, closed = false;
  let fetchStream!: FetchLike;
  const dispose = openSiteThemePreviewStream({
    target: { port: 4100, workspaceId: 'own ws', partition: 'own', lifecycle: {} },
    getRevision: () => revision,
    onFrame: ({ frame }) => received.push(frame),
    fetch: async (url, init) => { calls.push([url, init]); return {} as never; },
  }, {
    open: (url, options) => {
      assert.equal(url, 'http://127.0.0.1:4100/api/admin/v1/workspaces/own%20ws/settings/events?themePreview=1');
      fetchStream = options.fetch;
      return { addEventListener: (name, listener) => { events.set(name, listener); }, close: () => { closed = true; } };
    },
  });
  void fetchStream('ignored', streamInit); revision = 'saved'; void fetchStream('ignored', streamInit);
  assert.equal(new URL(String((calls[1] as unknown[])[0])).searchParams.get('themeRevision'), 'saved');
  for (const data of ['bad json', '{}', '{"revision":7}', '{"revision":"bad space"}']) events.get('theme-preview-refresh')!({ data });
  events.get('theme-preview-refresh')!({ data: '{"revision":"valid","path":"/about"}' });
  assert.deepEqual(received, [{ revision: 'valid', path: '/about' }]);
  dispose(); assert.equal(closed, true);
  events.get('theme-preview-refresh')!({ data: '{"revision":"late"}' });
  assert.equal(received.length, 1);
});

test('a stream reconnect resumes from the last revision it delivered, not one it skipped', () => {
  const target = { port: 4000, workspaceId: 'ws', partition: 'own', lifecycle: {} };
  let getRevision!: () => string | undefined, onFrame!: (required: { frame: { revision: string } }) => void;
  const manager = createSiteThemePreviewSubscriptions({ ports: {
    current: () => target,
    open: (input) => { ({ getRevision, onFrame } = input); return () => {}; },
  } });
  const off = manager.watch({ siteDir: '/a', listener: () => {} });
  assert.equal(getRevision(), undefined);
  onFrame({ frame: { revision: 'one' } });
  assert.equal(getRevision(), 'one');
  off(); manager.dispose();
});

test('a frame with a non-string path is rejected, and a frame without a path carries none', () => {
  let listener!: (event: { data: string }) => void;
  const received: unknown[] = [];
  openSiteThemePreviewStream({
    target: { port: 4100, workspaceId: 'ws', partition: 'own', lifecycle: {} },
    getRevision: () => undefined, onFrame: ({ frame }) => received.push(frame), fetch: async () => ({}) as never,
  }, { open: () => ({ addEventListener: (_name, l) => { listener = l; }, close: () => {} }) });
  listener({ data: '{"revision":"r1","path":7}' });
  listener({ data: '{"revision":"r2"}' });
  assert.deepEqual(received, [{ revision: 'r2' }]);
  assert.equal('path' in (received[0] as object), false);
});

test('by default the stream is a real EventSource over the injected fetch, delivering the feed\'s refresh events', async () => {
  const requested: string[] = [];
  let resolveFrame!: (frame: unknown) => void;
  const first = new Promise((resolve) => { resolveFrame = resolve; });
  const close = openSiteThemePreviewStream({
    target: { port: 4100, workspaceId: 'ws', partition: 'own', lifecycle: {} },
    getRevision: () => 'last-seen',
    onFrame: ({ frame }) => resolveFrame(frame),
    fetch: (async (url: string) => {
      requested.push(url);
      return new Response('event: theme-preview-refresh\ndata: {"revision":"fresh","path":"/"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as never,
  });
  try {
    assert.deepEqual(await first, { revision: 'fresh', path: '/' });
    assert.equal(new URL(requested[0]!).searchParams.get('themeRevision'), 'last-seen');
  } finally {
    close();
  }
});

test('an unexpected listener fault records once and the other tab still refreshes', () => {
  let onFrame!: (required: { frame: { revision: string } }) => void;
  const delivered: string[] = [];
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0001'], iso: '2026-11-28T00:00:00Z' });
  const target = { port: 4000, workspaceId: 'ws', partition: 'own', lifecycle: {} };
  const manager = createSiteThemePreviewSubscriptions({ reporter, ports: {
    current: () => target,
    open: (input) => { onFrame = input.onFrame; return () => {}; },
  } });
  manager.watch({ siteDir: '/a', listener: () => { throw new Error('PRIVATE_LISTENER'); } });
  manager.watch({ siteDir: '/a', listener: () => assert.fail('destroyed watcher') }, { isLive: () => false });
  manager.watch({ siteDir: '/a', listener: ({ frame }) => delivered.push(frame.revision) });
  onFrame({ frame: { revision: 'one' } });
  assert.deepEqual(delivered, ['one']);
  assert.deepEqual(reports.map(report => report.context.operation), ['desktop.preview.listener']);
  manager.dispose();
});

test('only a decoded feed frame can reach the stream callback incident owner', () => {
  let emit!: (event: { data: string }) => void;
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0000-0000-0000-0001'], iso: '2026-11-28T00:00:00Z' });
  openSiteThemePreviewStream({
    target: { port: 4100, workspaceId: 'ws', partition: 'own', lifecycle: {} },
    getRevision: () => undefined, reporter,
    onFrame: () => { throw new Error('PRIVATE_CALLBACK'); },
    fetch: async () => ({}) as never,
  }, { open: () => ({ addEventListener: (_name, listener) => { emit = listener; }, close() {} }) });
  emit({ data: 'malformed' });
  emit({ data: '{"revision":7}' });
  assert.equal(reports.length, 0);
  emit({ data: '{"revision":"valid"}' });
  assert.deepEqual(reports.map(report => report.context.operation), ['desktop.preview.frame']);
});

test('dispose closes every open stream even when one close throws, and stopping an unwatched site is a no-op', () => {
  const lifecycle = {};
  const closed: string[] = [];
  const manager = createSiteThemePreviewSubscriptions({ ports: {
    current: () => ({ port: 4000, workspaceId: 'ws', partition: 'own', lifecycle }),
    open: ({ siteDir }) => () => { closed.push(siteDir); if (siteDir === '/a') throw new Error('already closed'); },
  } });
  manager.stop({ siteDir: '/never-watched' });
  manager.watch({ siteDir: '/a', listener: () => {} });
  manager.watch({ siteDir: '/b', listener: () => {} });
  assert.doesNotThrow(() => manager.dispose());
  assert.deepEqual(closed, ['/a', '/b']);
});

test('a stream from the previous lifecycle cannot advance the revision before the watcher is resynced', () => {
  const siteDir = '/sites/theme';
  let target = { port: 4100, workspaceId: 'theme', partition: 'p', lifecycle: {} };
  const frames: string[] = [];
  const connections: { push: (revision: string) => void; revision: () => string | undefined }[] = [];
  const manager = createSiteThemePreviewSubscriptions({ ports: {
    current: () => target,
    open: ({ onFrame, getRevision }) => {
      connections.push({ push: (revision) => onFrame({ frame: { revision } }), revision: getRevision });
      return () => {};
    },
  } });
  const unwatch = manager.watch({ siteDir, listener: ({ frame }) => frames.push(frame.revision) });
  try {
    const first = connections[0]!;
    first.push('first');
    target = { ...target, lifecycle: {} };
    first.push('stale');
    assert.deepEqual(frames, ['first']);
    assert.equal(first.revision(), 'first');
    manager.sync({ siteDir });
    assert.equal(connections.length, 2);
    connections[1]!.push('replacement');
    assert.deepEqual(frames, ['first', 'replacement']);
  } finally { unwatch(); }
});

test("preview feed misses are observed through the site's own session with fixed coordinates", async () => {
  const failure = new Error("PRIVATE_PREVIEW_FETCH");
  const recorded: unknown[] = [];
  const fetch = bindDesktopSiteFetch({
    operation: "desktop.site-preview.fetch",
    session: ({ partition }) => {
      assert.equal(partition, "persist:theme");
      return { fetch: async (_url, init) => {
        assert.equal(init?.credentials, "include");
        throw failure;
      } };
    },
    operations: { trackOperation: input => {
      recorded.push(input);
      return { run: fn => fn(), end: outcome => recorded.push(outcome) };
    } },
  });
  let request!: () => Promise<unknown>;
  const target = { port: 4100, workspaceId: "private-workspace", partition: "persist:theme", lifecycle: {} };
  const stop = openSiteThemePreviewStream({
    target, getRevision: () => undefined, onFrame: () => assert.fail("the request failed"),
    fetch: (url, init) => fetch({ partition: target.partition, url: String(url), init: { ...init, credentials: "include" } }),
  }, { open: (_url, options) => {
    request = () => options.fetch("unused", streamInit);
    return { addEventListener() {}, close() {} };
  } });
  try { await assert.rejects(request(), error => error === failure); }
  finally { stop(); }
  assert.deepEqual(recorded, [
    { name: "desktop.site-preview.fetch", attributes: { target: "site-session" } }, { outcome: "failed", failed: true },
  ]);
});
