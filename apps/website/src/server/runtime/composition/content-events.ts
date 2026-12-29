import type { EventBusPort } from "@jini-ai/core/contracts/events";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";

/** Subscribe once per site's bus at boot. Domain IDs let the provider dedupe outbox redelivery.
 * Creates/saves originate inside revision transactions; publishes reuse entry.published, including go-live.
 * @complexity O(1) setup and per event; no content reads or unbounded local dedupe state. */
export async function registerContentAnalytics(
  { deps }: { deps: ContentAnalyticsDeps },
  _optional: Record<string, never> = {},
): Promise<void> {
  for (const [topic, action] of [["content.created", "created"], ["content.saved", null], ["entry.published", "published"]] as const) {
    await deps.bus.subscribe<ContentEventPayload>({
      eventName: topic,
      handler: contentAnalyticsHandler({ deps, action }),
    });
  }
}

type ContentAnalyticsDeps = { bus: EventBusPort; tracker: Tracker; workspaceId: string };
type ContentEventPayload = { contentType?: string; entryId?: string; actorId?: string; source?: string; initialStatus?: string };
type ContentEvent = Parameters<Parameters<EventBusPort["subscribe"]>[0]["handler"]>[0] & { payload: ContentEventPayload };

/** One topic's capture: this site's posts and pages only, named by kind and action. */
function contentAnalyticsHandler({ deps, action }: { deps: ContentAnalyticsDeps; action: "created" | "published" | null }) {
  return async (event: ContentEvent) => {
    if (event.workspaceId !== deps.workspaceId) return;
    const payload = event.payload;
    if (payload.contentType !== "post" && payload.contentType !== "page") return;
    const resourceId = payload.entryId ?? event.aggregateId;
    if (!resourceId) return;
    const kind = payload.contentType;
    const name = action === null ? "content_saved" : `${kind}_${action}`;
    void deps.tracker.capture({ name, userId: payload.actorId ?? `system:${deps.workspaceId}` }, { properties: {
      eventId: event.id, resourceKind: kind, resourceId,
      ...contentEventDetail({ payload }),
    } });
  };
}

function contentEventDetail({ payload }: { payload: ContentEventPayload }) {
  return {
    source: payload.source === "admin" || payload.source === "assistant" ? payload.source : "service",
    ...(payload.initialStatus ? { initialStatus: payload.initialStatus } : {}),
  };
}
