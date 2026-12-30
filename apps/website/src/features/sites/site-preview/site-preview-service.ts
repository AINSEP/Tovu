/**
 * @file When an admin Sites card's preview is (re)captured, and the one-at-a-time queue that does it.
 *
 * Policy, mirroring the desktop's `site-preview-scheduler.ts` and adding the one thing a browser
 * admin needs that the desktop does not (a long-lived server outlives many card views):
 *
 * - **Never on the request path.** {@link SitePreviewService.versions} only reads mtimes and
 *   enqueues; the Sites listing never waits on a capture, and the image route only reads the file.
 * - **Only running sites.** A stopped site has no address; its card shows the last capture.
 * - **Once per live lifecycle**, like the desktop (a restart is a new pid, so a new capture), plus a
 *   refresh when the stored capture is older than `refreshMs` while someone is looking at the
 *   Sites screen — "recent", without a timer running when nobody is.
 * - **One capture at a time, machine-wide for this server**, deduped by site name, and a failed site
 *   waits `retryMs` before it is tried again, so a broken site cannot keep a browser busy.
 * - **A capture older than the site's `createdAt` is ignored**: it belongs to a deleted folder that
 *   had the same name, and must not decorate its replacement.
 *
 * The browser, store, clock and deferral are ports; this module does no I/O itself.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { SitePreviewStore } from "./site-preview-store.js";

/** Capture targets come from the same producer the Sites HTTP route uses. */
export type SitePreviewTarget = ReturnType<typeof import("@jini-ai/cms/admin-http/routes/sites/site-previews").sitePreviewTargets>[number];

export interface SitePreviewCapturePort {
  /** The resized image bytes, or `null` on any failure. Must not throw. */
  capture(required: { url: string }, optional?: {}): Promise<Buffer | null>;
  /** Release the browser once the queue drains, so no Chromium idles between card views. */
  close(required?: {}, optional?: {}): Promise<void>;
}

export interface SitePreviewService {
  /**
   * Version tokens for every listed site that has a usable capture, and enqueue whichever running
   * targets are due. Returns immediately.
   */
  versions(required: { sites: readonly { name: string; createdAt: string }[]; targets: readonly SitePreviewTarget[] }, optional?: {}): Record<string, number>;
  read(required: { name: string }, optional?: {}): Buffer | null;
  /** Resolves once the queue is empty — for tests and shutdown, never awaited by a route. */
  idle(required?: {}, optional?: {}): Promise<void>;
}

export interface SitePreviewServiceOptions {
  now?: () => number;
  /** A stored capture older than this is refreshed while the Sites screen is being viewed. */
  refreshMs?: number;
  /** A site whose capture failed is not retried sooner than this. */
  retryMs?: number;
  /** Runs the drain off the caller's stack (`setImmediate` in production). */
  defer?: (work: () => void) => void;
  tracker?: Pick<Tracker, "trace"> | undefined;
}

const MINUTE_MS = 60_000;

function captureJob({ store, capture, target }: { store: SitePreviewStore; capture: SitePreviewCapturePort; target: SitePreviewTarget },
  { tracker }: Pick<SitePreviewServiceOptions, "tracker"> = {}) {
  const work = () => orFallback<number | null | undefined>({ work: async () => {
    const bytes = await capture.capture({ url: target.url });
    return bytes === null ? null : store.write({ name: target.name, bytes });
  }, fallback: undefined, step: "Capture a site preview" });
  if (!tracker) return work();
  // A background job's target address and site name are unnecessary for diagnosing the queue.
  return tracker.trace({ name: "site.preview.capture", run: async span => {
    const written = await work();
    const failed = typeof written !== "number";
    span.setOutcome({ outcome: failed ? "failed" : "captured", failed });
    return written;
  } });
}

function createPreviewQueue({ store, capture, now, defer, capturedLifecycle, failedAt, queue }: {
  store: SitePreviewStore; capture: SitePreviewCapturePort; now: () => number; defer: (work: () => void) => void;
  capturedLifecycle: Map<string, string>; failedAt: Map<string, number>; queue: SitePreviewTarget[];
}, { tracker }: Pick<SitePreviewServiceOptions, "tracker"> = {}) {
  let active: string | null = null;

  let drain: Promise<void> = Promise.resolve();


  async function runQueue(): Promise<void> {
    try {
      for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
        active = target.name;
        const written = await captureJob({ store, capture, target }, { tracker });
        // An unexpected port exception stays eligible for retry on the next listing.
        if (written === undefined) continue;
        if (written === null) {
          failedAt.set(target.name, now());
        } else {
          failedAt.delete(target.name);
          capturedLifecycle.set(target.name, target.lifecycle);
        }
      }
    } finally {
      active = null;
      await capture.close();
    }
  }


  function enqueue(target: SitePreviewTarget): void {
    const wasIdle = queue.length === 0 && active === null;
    queue.push(target);
    if (!wasIdle) return;
    const previousDrain = drain;
    drain = new Promise<void>((resolve) => {
      // A listing can enqueue work while the previous browser is still closing.
      defer(() => { void previousDrain.then(runQueue).then(resolve, resolve); });
    });
  }
  async function idle(): Promise<void> {
    // Closing the browser can overlap a listing that schedules another drain.
    let current: Promise<void>;
    do {
      current = drain;
      await current;
    } while (current !== drain);
  }
  return { enqueue, get active() { return active; }, idle };
}


/**
 * @complexity `versions` is O(s + t·q) for s sites, t targets and a queue of at most t entries
 *   (t ≤ the local-site limit + 1, so in practice a handful); the drain is one capture at a time.
 */
export function createSitePreviewService(
  { store, capture }: { store: SitePreviewStore; capture: SitePreviewCapturePort },
  { now = Date.now, refreshMs = 30 * MINUTE_MS, retryMs = 5 * MINUTE_MS, tracker, defer = (work) => { setImmediate(work); } }: SitePreviewServiceOptions = {},
): SitePreviewService {
  const capturedLifecycle = new Map<string, string>();
  const failedAt = new Map<string, number>();
  const queue: SitePreviewTarget[] = [];
  const queueState = createPreviewQueue({ store, capture, now, defer, capturedLifecycle, failedAt, queue }, { tracker });

  /** A capture made before this folder existed belongs to a deleted namesake. */
  function usableVersion({ name, createdAt }: { name: string; createdAt: string }, _optional = {}): number | null {
    const version = store.version({ name });
    const created = Date.parse(createdAt);
    if (version === null || created > version) return null;
    return version;
  }

  function isDue({ target, version }: { target: SitePreviewTarget; version: number | null }, _optional = {}): boolean {
    if (queueState.active === target.name || queue.some((queued) => queued.name === target.name)) return false;
    const failed = failedAt.get(target.name);
    if (failed !== undefined && now() - failed < retryMs) return false;
    if (version === null || capturedLifecycle.get(target.name) !== target.lifecycle) return true;
    return now() - version >= refreshMs;
  }

  return {
    versions({ sites, targets }) {
      const result: Record<string, number> = {};
      const siteNames = new Set(sites.map((site) => site.name));
      for (const site of sites) {
        const version = usableVersion({ name: site.name, createdAt: site.createdAt });
        if (version !== null) result[site.name] = version;
      }
      for (const target of targets) {
        if (!siteNames.has(target.name)) continue;
        if (isDue({ target, version: result[target.name] ?? null })) queueState.enqueue(target);
      }
      return result;
    },
    read({ name }) {
      return store.read({ name });
    },
    idle() {
      return queueState.idle();
    },
  };
}
