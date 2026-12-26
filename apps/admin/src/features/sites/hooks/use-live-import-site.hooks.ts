import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminLocalSiteState } from "@jini-ai/core/contracts/site/admin-sites";
import { describeApiError } from "@/lib/admin-http/request";

import { siteWriteErrorKey } from "../rules";
import { defaultSitesPort } from "./sites-dependencies.hooks";
import type { SitesPort } from "@jini-ai/admin/screens/sites/sites-port.hooks";
import { validWebsiteAddress } from "./site-transfer-rules";

import { interpolate, type Translate } from '@jini-ai/core/text';
/**
 * @file "From a live website" on the web admin makes a NEW site (owner, 2026-11-10), the way the
 * desktop app's Import page does, and never imports into the site this page belongs to. It reuses
 * the Sites screen's own Create and Start, then opens the new site's Import tab with the address
 * filled in (`?liveImport=`, the same query the desktop app opens), where the owner presses Send.
 */

export interface LiveImportSiteController {
  creating: boolean;
  error: string | null;
  start: (address: string) => Promise<void>;
}

/** Same wording for both ways a made site can fail to come up. */
const NOT_STARTED = "{name} was made but didn't start. Start it from All sites, then import there.";

/**
 * A free folder name for the new site, from the address's host: `www.example.com` → `example-com`.
 * @complexity O(taken) per call.
 */
export function liveImportSiteName({ address, taken }: { address: string; taken: readonly string[] }, _optional = {}): string {
  const host = new URL(address.trim()).hostname.toLowerCase().replace(/^www\./, "");
  // Folder names are lowercase letters, digits and dashes (`siteNameErrorKey`); room is left for a "-n" suffix.
  const base = host.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90) || "imported-site";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** The new site's Import tab with the address filled in. @complexity O(1). */
export function liveImportAdminUrl({ adminUrl, address }: { adminUrl: string; address: string }, _optional = {}): string {
  const url = new URL("import-export", adminUrl.endsWith("/") ? adminUrl : `${adminUrl}/`);
  url.searchParams.set("tab", "import");
  url.searchParams.set("liveImport", address.trim());
  return url.toString();
}

function sleep({ ms, signal }: { ms: number; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/** A site is ready for import only when it is running and has an admin address. @complexity O(1). */
function runningAdminUrl({ state }: { state: AdminLocalSiteState | undefined }, _optional = {}): string | null {
  return state?.status === "running" && state.adminUrl ? state.adminUrl : null;
}

function retryPause({ wait, signal }: { wait?: (required: { ms: number }) => Promise<void>; signal: AbortSignal }) {
  return wait ?? (({ ms }: { ms: number }) => sleep({ ms, signal }));
}

/**
 * Starts the made site and waits for its admin, re-reading the Sites list the way its cards do.
 * @returns the running site's admin address, or null when it crashed or never came up.
 * @complexity O(attempts) list reads.
 */
async function startAndWait(
  { port, name, wait, attempts, signal }: { port: SitesPort; name: string; wait?: (required: { ms: number }) => Promise<void>; attempts: number; signal: AbortSignal },
  _optional = {},
): Promise<string | null> {
  const pause = retryPause({ wait, signal });
  let state = (await port.manageLocalSite?.({ name, action: "start", confirmed: true })) as AdminLocalSiteState | undefined;
  for (let tries = 0; ; tries += 1) {
    const adminUrl = runningAdminUrl({ state });
    if (adminUrl) return adminUrl;
    if (tries >= attempts || state?.status === "crashed") return null;
    signal.throwIfAborted();
    await pause({ ms: 1000 });
    signal.throwIfAborted();
    state = (await port.listSites()).localSites?.find((site) => site.name === name);
  }
}

function liveImportFailureReason(failure: unknown, t: Translate): string {
  const key = siteWriteErrorKey({ e: failure });
  return key ? t(key) : describeApiError({ e: failure instanceof Error ? failure : new Error("Request failed"), fallback: t("Couldn't make the new site.") });
}

/**
 * @param required.port the Sites screen's port: its Create, Start, list and open.
 * @param optional.wait,optional.attempts the pause between list reads, and how many (a start can take a minute).
 * @complexity O(1) state; see {@link startAndWait} for the reads.
 */
export function useLiveImportSite(
  { port, t }: { port: SitesPort; t: Translate },
  { wait, attempts = 120 }: { wait?: (required: { ms: number }, optional?: Record<string, never>) => Promise<void>; attempts?: number } = {},
): LiveImportSiteController {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, not `creating`: a second press can land before React re-renders with the first one.
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);

  const start = useCallback(async (address: string) => {
    if (pending.current || !validWebsiteAddress({ address: address })) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setCreating(true);
    setError(null);
    let made: string | null = null;
    try {
      const taken = (await port.listSites()).sites.map((site) => site.name);
      signal.throwIfAborted();
      made = (await port.createSite({ name: liveImportSiteName({ address, taken }) })).site.name;
      const adminUrl = await startAndWait({ port, name: made, wait, attempts, signal });
      signal.throwIfAborted();
      if (adminUrl) port.openSite?.({ url: liveImportAdminUrl({ adminUrl, address }) });
      else setError(interpolate({ template: t(NOT_STARTED), vars: { name: made } }));
    } catch (failure) {
      if (signal.aborted) return;
      const reason = liveImportFailureReason(failure, t);
      setError(made === null ? reason : `${interpolate({ template: t(NOT_STARTED), vars: { name: made } })} ${reason}`);
    } finally {
      pending.current = null;
      if (!signal.aborted) setCreating(false);
    }
  }, [port, t, wait, attempts]);

  return { creating, error, start };
}

export function useWiredLiveImportSite({ t }: { t: Translate }): LiveImportSiteController {
  return useLiveImportSite({ port: defaultSitesPort, t });
}
