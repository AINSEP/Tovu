/** Tovu theme feed adapter. Transport and lifecycle ports keep the desktop shell replaceable.
 * NEEDS-JINI: reusable watched-stream ownership belongs in @jini-ai/desktop-host (read-only dispatch). */
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { DesktopIpcFailure } from './contracts/desktop-ipc-failure.ts';
import { recordDesktopIpcFailure } from './desktop-ipc-failure.ts';
import { EventSource } from 'eventsource';
import type { SiteThemePreviewRefresh } from './contracts/project.ts';

export interface ThemePreviewFrame { revision: string; path?: string }
export interface SiteThemePreviewTarget {
  port: number;
  workspaceId: string;
  partition: string;
  /** The actual supervised server handle, so even a restart reusing a port is a new lifecycle. */
  lifecycle: object;
}
interface StreamSource {
  addEventListener: (name: string, listener: (event: { data: string }) => void) => void;
  close: () => void;
}
type StreamFetch = NonNullable<ConstructorParameters<typeof EventSource>[1]>['fetch'];

export function openSiteThemePreviewStream(
  { target, getRevision, onFrame, fetch, reporter }: {
    target: SiteThemePreviewTarget;
    getRevision: () => string | undefined;
    onFrame: (required: { frame: ThemePreviewFrame }, optional?: {}) => void;
    fetch: NonNullable<StreamFetch>;
    reporter?: Pick<ErrorReporter, "record">;
  },
  { open = (url, options) => new EventSource(url, options) }: {
    open?: (url: string, options: { fetch: NonNullable<StreamFetch> }) => StreamSource;
  } = {},
): () => void {
  const url = `http://127.0.0.1:${target.port}/api/admin/v1/workspaces/${encodeURIComponent(target.workspaceId)}/settings/events?themePreview=1`;
  let closed = false;
  const source = open(url, { fetch: (_url, init) => {
    // Every retry uses the same site's cookie jar and the last revision it actually delivered.
    const next = new URL(url);
    const revision = getRevision();
    if (revision) next.searchParams.set('themeRevision', revision);
    return fetch(next.href, init);
  } });
  const receive = (event: { data: string }): void => {
    if (closed) return;
    const refresh = parseThemePreviewFrame({ data: event.data });
    if (!refresh) return;
    try { onFrame({ frame: refresh }); }
    catch (error) { reporter?.record({ error, operation: 'desktop.preview.frame', step: 'Deliver a theme preview frame' }); }
  };
  try { source.addEventListener('theme-preview-refresh', receive); }
  catch (error) {
    try { source.close(); } catch { /* The failed registration still owns the incident. */ }
    throw error;
  }
  return () => { closed = true; source.close(); };
}

function parseThemePreviewFrame({ data }: { data: string }, _optional = {}): ThemePreviewFrame | undefined {
  let frame: unknown;
  try { frame = JSON.parse(data); } catch { return undefined; }
  return themePreviewFrame({ frame });
}

/** Validate the Tovu feed's refresh frame; unsupported frames are ignored.
 * @complexity O(n) in revision length.
 */
function themePreviewFrame({ frame }: { frame: unknown }, _options = {}): ThemePreviewFrame | undefined {
  const input = { frame };
  if (!hasPreviewRevision(input)) return undefined;
  const valid = input.frame;
  if ('path' in valid && typeof valid.path !== 'string') return undefined;
  return { revision: valid.revision, ...('path' in valid ? { path: valid.path as string } : {}) };
}

/** Narrow a raw feed frame to the revision contract before reading optional fields.
 * @complexity O(n) in revision length.
 */
function hasPreviewRevision(input: { frame: unknown }, _options = {}): input is { frame: { revision: string } } {
  const { frame } = input;
  if (!frame || typeof frame !== 'object' || !('revision' in frame)) return false;
  return typeof frame.revision === 'string' && /^[\w-]{1,100}$/.test(frame.revision);
}

interface SiteThemePreviewPorts {
  current: (required: { siteDir: string }, optional: {}) => SiteThemePreviewTarget | undefined;
  open: (required: { siteDir: string; target: SiteThemePreviewTarget; getRevision: () => string | undefined; onFrame: (required: { frame: ThemePreviewFrame }, optional?: {}) => void }, optional: {}) => () => void;
}

type PreviewListener = (required: { frame: SiteThemePreviewRefresh }, optional?: {}) => void;
type PreviewWatcher = { listener: PreviewListener; isLive: () => boolean };
type PreviewStream = { target: SiteThemePreviewTarget; close?: () => void; revision?: string };
type Scope = { siteDir: string };
type WatchOptions = { isLive?: () => boolean; onOpenFailure?: (failure: DesktopIpcFailure) => void; observeClose?: boolean };

function deliverPreview(
  { watchers, frame, reporter }: { watchers: Iterable<PreviewWatcher>; frame: SiteThemePreviewRefresh; reporter?: Pick<ErrorReporter, 'record'> },
  _optional = {},
): void {
  for (const { listener, isLive } of watchers) {
    if (!isLive()) continue;
    try { listener({ frame }); }
    catch (error) {
      if (isLive()) reporter?.record({ error, operation: 'desktop.preview.listener', step: 'Notify a site preview watcher' });
    }
  }
}

function openPreviewStream({ ports, siteDir, stream, streams, listeners, reporter }: {
  ports: SiteThemePreviewPorts;
  siteDir: string;
  stream: PreviewStream;
  streams: Map<string, PreviewStream>;
  listeners: Set<PreviewWatcher>;
  reporter?: Pick<ErrorReporter, 'record'>;
}): DesktopIpcFailure | undefined {
  const { target } = stream;
  try {
    stream.close = ports.open({ siteDir, target, getRevision: () => stream.revision, onFrame: ({ frame }) => {
      if (streams.get(siteDir) !== stream || ports.current({ siteDir }, {})?.lifecycle !== target.lifecycle || stream.revision === frame.revision) return;
      stream.revision = frame.revision;
      deliverPreview({ watchers: listeners, frame: { siteDir, ...frame }, reporter });
    } }, {});
  } catch (error) {
    streams.delete(siteDir);
    // A later watch or lifecycle sync owns reopening this stream.
    return recordDesktopIpcFailure({ error, reporter, operation: 'desktop.preview.open', code: 'PREVIEW_WATCH_FAILED' });
  }
}

function addPreviewWatcher({ watchers, siteDir, watcher }: {
  watchers: Map<string, Set<PreviewWatcher>>;
  siteDir: string;
  watcher: PreviewWatcher;
}): Set<PreviewWatcher> {
  const listeners = watchers.get(siteDir) ?? new Set<PreviewWatcher>();
  watchers.set(siteDir, listeners);
  listeners.add(watcher);
  return listeners;
}

export function createSiteThemePreviewSubscriptions(
  { ports, reporter }: { ports: SiteThemePreviewPorts; reporter?: Pick<ErrorReporter, 'record'> },
  _optional = {},
): {
  sync(required: Scope, optional?: {}): DesktopIpcFailure | undefined;
  stop(required: Scope, optional?: {}): void;
  watch(required: Scope & { listener: PreviewListener }, optional?: WatchOptions): () => void;
  dispose(required?: {}, optional?: {}): void;
} {
  const watchers = new Map<string, Set<PreviewWatcher>>();
  const streams = new Map<string, PreviewStream>();
  const stop = ({ siteDir }: Scope, { observeClose = false }: { observeClose?: boolean } = {}): void => {
    const stream = streams.get(siteDir);
    // Remove ownership before closing: late callbacks cannot affect the replacement lifecycle.
    streams.delete(siteDir);
    try { stream?.close?.(); }
    catch (error) { if (observeClose) throw error; }
  };
  const sync = ({ siteDir }: Scope, _optional = {}): DesktopIpcFailure | undefined => {
    const target = ports.current({ siteDir }, {});
    const listeners = watchers.get(siteDir);
    if (!target || !listeners?.size) { stop({ siteDir }); return; }
    if (streams.get(siteDir)?.target.lifecycle === target.lifecycle) return;
    stop({ siteDir });
    const stream: PreviewStream = { target };
    streams.set(siteDir, stream);
    return openPreviewStream({ ports, siteDir, stream, streams, listeners, reporter });
  };
  const watch = ({ siteDir, listener }: Scope & { listener: PreviewListener }, {
    isLive = () => true, onOpenFailure, observeClose,
  }: WatchOptions = {}): (() => void) => {
    const watcher = { listener, isLive };
    const listeners = addPreviewWatcher({ watchers, siteDir, watcher });
    const unsubscribe = (): void => {
      if (!listeners.delete(watcher) || listeners.size !== 0) return;
      watchers.delete(siteDir);
      stop({ siteDir }, { observeClose });
    };
    try {
      const failure = sync({ siteDir });
      if (failure && onOpenFailure) { unsubscribe(); onOpenFailure(failure); }
    } catch (error) { unsubscribe(); throw error; }
    return unsubscribe;
  };
  return { sync, stop, watch, dispose: (_required = {}, _optional = {}) => {
    for (const siteDir of streams.keys()) stop({ siteDir });
    watchers.clear();
  } };
}
