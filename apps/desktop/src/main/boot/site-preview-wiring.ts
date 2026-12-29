/**
 * @file The card-preview capture: which live sites-home guest shows an open site, and the debounced
 * scheduler that captures it into the profile's preview store. Extracted from `main/index.ts`; the
 * decisions live in `site-preview.ts` and `site-preview-guests.ts`.
 */
import { app, type BrowserWindow, type WebContents } from "electron";
import { createPreviewScheduler } from "@jini-ai/desktop-host";
import { sitePartition } from "../../desktop-auth.ts";
import { writePreview } from "../../site-preview-store.ts";
import { createLivePreviewGuests, isLivePreviewGuestAllowed } from "./site-preview-guests.ts";
import { createSitePreviewCapture, createPreviewTargetResolver, PREVIEW_CAPTURE_DEBOUNCE_MS, type PreviewTarget } from "./site-preview.ts";
import type { DesktopPartitions } from "./profile-storage.ts";
import type { OpenSites } from "./open-site-types.ts";

/** Bind preview capture to the launch's open sites, partition sessions and sites home page. */
export function createSitePreviews(
  { openSites, desktopPartitions, shellUrl }: { openSites: OpenSites; desktopPartitions: Pick<DesktopPartitions, "siteSession">; shellUrl: string },
  _optional = {},
) {
  /** Resolve through the existing canonical site/server owner, never through a renderer claim. */
  const currentPreviewTarget = createPreviewTargetResolver({ ports: { openSite: ({ siteDir }) => openSites.get(siteDir),
    partitionFor: ({ siteDir }) => sitePartition({ siteDir }) } });
  const livePreviewGuests = createLivePreviewGuests<BrowserWindow, WebContents>({
    resolve: ({ url }) => {
      let origin: string;
      try { origin = new URL(url).origin; } catch { return undefined; }
      for (const entry of openSites.values()) {
        const { siteDir } = entry;
        if (new URL(entry.server.origin).origin !== origin) continue;
        const target = currentPreviewTarget({ siteDir });
        if (target) return { siteDir, ...target };
      }
      return undefined;
    },
    allowed: ({ owner, guest, target }) => isLivePreviewGuestAllowed({ owner, guest,
      shellUrl, partitionSession: desktopPartitions.siteSession({ partition: target.partition }) }),
    schedule: ({ siteDir }) => sitePreviewScheduler.schedule({ key: siteDir }, {}),
    cancel: ({ siteDir }) => sitePreviewScheduler.cancel({ key: siteDir }, {}),
  });
  const captureSitePreview = createSitePreviewCapture({ ports: {
    liveGuest: input => livePreviewGuests.liveGuest(input),
    writePreview: ({ siteDir, png }) => writePreview({ userDataDir: app.getPath("userData"), siteDir, bytes: png }),
    warn: ({ message }) => console.warn(message),
  } });
  const sitePreviewScheduler = createPreviewScheduler<ReturnType<typeof setTimeout>, PreviewTarget & { siteDir: string }>({ ports: {
    current: ({ key }) => { const target = currentPreviewTarget({ siteDir: key }); return target ? { siteDir: key, ...target } : undefined; }, capture: captureSitePreview,
    schedule: ({ work, delayMs }) => setTimeout(work, delayMs), cancel: ({ timer }) => clearTimeout(timer),
  } }, { debounceMs: PREVIEW_CAPTURE_DEBOUNCE_MS });
  return { livePreviewGuests, sitePreviewScheduler };
}
