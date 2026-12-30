import path from "node:path";
import { SharpImageTransformer } from "@jini-ai/cms/media/node";
/** Serving-host ownership for admin Sites card previews: one service (one capture queue, one lazy
 * browser) per binding, the same lifetime rule `local-site-host.ts` applies to its supervisor. */
import { isSiteSwitcherEnabled } from "#src/platform/site-dir/index";
import type { SiteBinding } from "@jini-ai/core/contracts/site/platform-site-dir";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import {
  createSitePreviewCaptureForHost,
  createSitePreviewService,
  createSitePreviewStore,
  sitePreviewRoot,
  type SitePreviewService,
} from "#src/features/sites/index";

const siteHosts = new Map<string, SitePreviewService>();
const themeHosts = new Map<string, SitePreviewService>();
type Options = { tracker?: Pick<Tracker, "trace"> | undefined };

/**
 * Lazy; launches nothing until a running site is first listed. Off (`undefined`) wherever local
 * site management is off — a production deployment pays no Chromium cost for one card it already
 * knows — and for an install-dir boot with no `sites/.tovu/` to store into.
 * @complexity O(1).
 */
export function sitePreviewServiceForHost({ binding }: { binding: SiteBinding }, options: Options = {}): SitePreviewService | undefined {
  return previewServiceForHost({ binding, hosts: siteHosts, kind: "sites" }, options);
}

/** Theme captures have their own queue/browser and per-site capture directory. */
export function themePreviewServiceForHost({ binding }: { binding: SiteBinding }, options: Options = {}): SitePreviewService | undefined {
  return previewServiceForHost({ binding, hosts: themeHosts, kind: "themes" }, options);
}

function previewServiceForHost({ binding, hosts, kind }: {
  binding: SiteBinding; hosts: Map<string, SitePreviewService>; kind: "sites" | "themes";
}, { tracker }: Options = {}): SitePreviewService | undefined {
  if (!isSiteSwitcherEnabled()) return undefined;
  const sitesRoot = sitePreviewRoot({ binding });
  if (sitesRoot === null) return undefined;
  const existing = hosts.get(binding.dir);
  if (existing) return existing;
  const root = kind === "themes" ? path.join(path.dirname(sitesRoot), "theme-previews", binding.name) : sitesRoot;
  const service = createSitePreviewService({ store: createSitePreviewStore({ root }), capture: createSitePreviewCaptureForHost({ imageCodec: new SharpImageTransformer() }) }, { tracker });
  hosts.set(binding.dir, service);
  return service;
}
