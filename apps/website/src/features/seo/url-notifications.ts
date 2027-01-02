import { createServerLogger } from "#src/platform/observability/server-logger";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isPrivateAddress } from "@jini-ai/platform/net";
import { getEffective, type SettingsRepoPort } from "@jini-ai/core/settings";
import { getEntryMeta, resolveWorkspaceOrigin, toAbsoluteUrl, type SeoPostRecord } from "@jini-ai/cms/seo";
import type { PostRepoPort } from "@jini-ai/cms/posts/post";
import type { DomainEvent, EventBusPort, OutboxPort } from "@jini-ai/core/contracts/events";
import type { HttpClientPort } from "#src/platform/http/index";
import type { SeoHostBindings } from "./index.js";
import { publicContent } from "./public-content.js";

const logger = createServerLogger({ event: "seo.url_notification.submit" });
/** The service that hears about changes, as its plugin declares it; `null` when none does. */
export interface UrlNotifier { label: string; endpoint: string; namespace: string; eventName: string }
type Site = { workspaceId: string; seoDeps: SeoHostBindings; seoReady: Promise<void>; settingsRepo: SettingsRepoPort };
type Deps = Site & { postRepo: Pick<PostRepoPort, "listRevisions">; outbox: OutboxPort; bus: EventBusPort; idGen: { newId(): string } };
type Change = { entryId: string; removedAt?: string };
type Addresses = (host: string) => Promise<string[]>;

async function enabled(site: Site, notifier: UrlNotifier) {
  await site.seoReady;
  const setting = await getEffective({ deps: { repo: site.settingsRepo }, namespace: notifier.namespace, key: "enabled", scopeContext: { workspaceId: site.workspaceId } });
  return setting?.value === true;
}

export async function urlNotificationSite(site: Site, notifier: UrlNotifier | null) {
  if (!notifier || !await enabled(site, notifier)) return null;
  const { workspaceId, seoDeps } = site;
  const origin = await resolveWorkspaceOrigin({ workspaceId, originRegistry: seoDeps.originRegistry, runtimeMode: seoDeps.runtimeMode });
  if (origin?.source !== "workspace-setting" || origin.scheme !== "https") return null;
  const base = toAbsoluteUrl({ origin, path: "/" });
  const host = new URL(base).hostname;
  if (!host.includes(".") || /\.(localhost|local|internal|lan|home|test|invalid)\.?$/i.test(host)) return null;
  // Public proof of control, scoped to this workspace and verified site address.
  const key = createHash("sha256").update(JSON.stringify([notifier.label, workspaceId, base])).digest("hex");
  return { origin, host, key, keyLocation: base + key + ".txt" };
}

async function removedPost(deps: Deps, change: Change) {
  const revisions = await deps.postRepo.listRevisions({ workspaceId: deps.workspaceId, postId: change.entryId });
  const at = revisions.map(row => row.recordedAt).lastIndexOf(change.removedAt ?? "");
  // Only the last public address is eligible. Never take the slug from the new draft.
  const previous = revisions[at - 1]?.stateJson;
  if (!previous || !change.removedAt || previous.workspaceId !== deps.workspaceId) return null;
  if (previous.kind !== "page" && previous.kind !== "post") return null;
  const post: SeoPostRecord = { ...previous, kind: previous.kind };
  if (!deps.seoDeps.liveness.isLiveAt({ post, nowIso: change.removedAt })) return null;
  return deps.seoDeps.isPubliclyAccessible({ post }) ? post : null;
}

async function indexablePath(site: Site, post: SeoPostRecord) {
  // Evaluate robots on the same snapshot as visibility, including the pre-removal revision.
  const deps = { ...site.seoDeps, postRepo: { ...site.seoDeps.postRepo, findById: async () => post } };
  const meta = await getEntryMeta({ deps, input: { workspaceId: site.workspaceId, entryId: post.id } });
  return meta.robots.noindex ? null : deps.urls.postPublicPath({ slug: post.slug });
}

async function pathsFor(deps: Deps, changes: Change[]) {
  const live = new Map((await publicContent(deps)).map(post => [post.id, post]));
  const paths = new Set<string>();
  for (const change of changes) {
    const post = change.removedAt ? await removedPost(deps, change) : live.get(change.entryId);
    if (!post) continue;
    const path = await indexablePath(deps, post);
    if (path) paths.add(path);
  }
  return [...paths];
}

async function submit(deps: Deps, notifier: UrlNotifier, changes: Change[], client: HttpClientPort, addresses: Addresses) {
  const site = await urlNotificationSite(deps, notifier);
  if (!site) return;
  const { origin, key, keyLocation, host } = site;
  const paths = await pathsFor(deps, changes);
  if (!paths.length) return;
  const peers = await addresses(host);
  if (!peers.length || peers.some(address => isPrivateAddress({ address }))) return;
  const urlList = paths.map(path => toAbsoluteUrl({ origin, path }));
  const response = await client.send({
    url: notifier.endpoint, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ host, key, keyLocation, urlList }), idleTimeoutMs: 3000, totalDeadlineMs: 5000,
  }, { redirect: "error" });
  if (response.status >= 500) throw new Error(`${notifier.label} temporarily unavailable`);
  if (response.status >= 400) logger.warn({ message: `${notifier.label} rejected the submission (HTTP ${response.status}).` });
}

async function resolveAddresses(host: string) {
  return (await lookup(host, { all: true })).map(peer => peer.address);
}

/** Each change is durable independently. A warm worker can deliver nearby rows together.
 * After a restart or eviction the row's own payload still suffices. Only successful batches
 * suppress subsequent deliveries, and the outbox owns the bounded retry schedule. */
export function subscribeUrlNotifications(deps: Deps, notifier: UrlNotifier | null, client: HttpClientPort, addresses: Addresses = resolveAddresses) {
  if (!notifier) return;
  const { eventName } = notifier;
  const pending = new Map<string, Change>();
  const delivered = new Set<string>();
  const enqueue = async (event: DomainEvent) => {
    if (event.workspaceId !== deps.workspaceId || typeof event.payload.entryId !== "string") return;
    if (!await enabled(deps, notifier)) return;
    const payload = { entryId: event.payload.entryId, ...(event.name === "entry.unpublished" ? { removedAt: event.occurredAt } : {}) };
    const id = deps.idGen.newId();
    await deps.outbox.enqueue({ id, workspaceId: deps.workspaceId, occurredAt: deps.seoDeps.clock.nowIso(), name: eventName, payload });
    if (pending.size < 100) pending.set(id, payload);
  };
  for (const name of ["entry.published", "entry.updated", "entry.unpublished"]) {
    void deps.bus.subscribe<Record<string, unknown>>({ eventName: name, handler: enqueue });
  }
  void deps.bus.subscribe<Change>({ eventName, handler: async event => {
    if (event.workspaceId !== deps.workspaceId || delivered.delete(event.id)) return;
    const batch = new Map(pending);
    batch.set(event.id, event.payload);
    pending.clear();
    await submit(deps, notifier, [...batch.values()], client, addresses);
    for (const id of batch.keys()) {
      if (id !== event.id && delivered.size < 500) delivered.add(id);
    }
  } });
}
