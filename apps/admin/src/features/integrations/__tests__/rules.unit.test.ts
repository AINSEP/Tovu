import { tIntegrations } from "@/lib/i18n-common";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import { describe, expect, it, vi } from "vitest";

import type { AdminWebhookDeliveryResponse, AdminWebhookSubscriptionResponse } from "@jini-ai/core/contracts/site/cms-integrations";
import { displayTimestamp, integrationRowMenuItems, parseTopics, visibleIntegrationsError } from "@jini-ai/integrations/react/webhooks/rules";

/**
 * @file Pure-logic coverage for `features/integrations/rules.ts` — the row-menu builder whose
 * `status === "paused"` label branch used to be reachable only by rendering the table and opening
 * the popover (per the file's own header), the topics parser, and the delivery-log timestamp
 * fallback.
 */

const SUBSCRIPTION: AdminWebhookSubscriptionResponse = {
  id: "sub1",
  label: "My webhook",
  targetUrl: "https://example.com/hooks",
  topics: ["post.published"],
  status: "active",
  secretVersion: 1,
  previousSecretVersion: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  disabledAt: null,
  lastDelivery: null,
};

describe("visibleIntegrationsError", () => {
  it("prioritizes a toggle failure over delete and initial load failures", () => {
    expect(visibleIntegrationsError({ translate: tIntegrations, describeApiError,
      // Distinct server messages (ApiError) keep the priority observable; plain Errors all redact.
      toggleError: new ApiError({ message: "toggle denied", status: 403 }), deleteError: new ApiError({ message: "delete denied", status: 403 }),
      listError: new ApiError({ message: "load failed", status: 500 }), hasSubscriptions: false, locale: "en",
    })).toBe("toggle denied");
  });

  it("prioritizes a delete failure over an initial load failure", () => {
    expect(visibleIntegrationsError({ translate: tIntegrations, describeApiError,
      toggleError: null, deleteError: new ApiError({ message: "delete denied", status: 403 }),
      listError: new ApiError({ message: "load failed", status: 500 }), hasSubscriptions: false, locale: "en",
    })).toBe("delete denied");
  });

  it("keeps loaded subscriptions usable when a background refresh fails", () => {
    expect(visibleIntegrationsError({ translate: tIntegrations, describeApiError,
      toggleError: null, deleteError: null, listError: new Error("refresh failed"), hasSubscriptions: true, locale: "en",
    })).toBeNull();
  });

  it("shows an initial load failure when no subscriptions have loaded", () => {
    expect(visibleIntegrationsError({ translate: tIntegrations, describeApiError,
      toggleError: null, deleteError: null, listError: new Error("load failed"), hasSubscriptions: false, locale: "en",
    })).toBe("failed to load integrations");
  });

  it("has no banner while an initial load is pending without errors", () => {
    expect(visibleIntegrationsError({ translate: tIntegrations, describeApiError,
      toggleError: null, deleteError: null, listError: null, hasSubscriptions: false, locale: "en",
    })).toBeNull();
  });
});

describe("parseTopics", () => {
  it("splits, trims, and drops blanks", () => {
    expect(parseTopics({ raw: "post.published, post.deleted ,  , comment.created" })).toEqual([
      "post.published",
      "post.deleted",
      "comment.created",
    ]);
  });

  it("returns an empty list for an empty or whitespace-only string", () => {
    expect(parseTopics({ raw: "" })).toEqual([]);
    expect(parseTopics({ raw: "   " })).toEqual([]);
  });

  it("returns a single-element list for one topic with no commas", () => {
    expect(parseTopics({ raw: "post.published" })).toEqual(["post.published"]);
  });
});

describe("integrationRowMenuItems", () => {
  const handlers = { onTogglePause: vi.fn(), onDelete: vi.fn() };

  it("an active subscription's pause item reads Pause", () => {
    const items = integrationRowMenuItems({ translate: tIntegrations, subscription: SUBSCRIPTION, handlers: handlers, locale: "en" });
    expect(items.find((i) => i.key === "pause")?.label).toBe("Pause");
  });

  it("a paused subscription's pause item reads Resume", () => {
    const items = integrationRowMenuItems({ translate: tIntegrations, subscription: { ...SUBSCRIPTION, status: "paused" }, handlers: handlers, locale: "en" });
    expect(items.find((i) => i.key === "pause")?.label).toBe("Resume");
  });

  it("delete is marked destructive; both items wire through to their handlers", () => {
    handlers.onTogglePause.mockClear();
    handlers.onDelete.mockClear();
    const items = integrationRowMenuItems({ translate: tIntegrations, subscription: SUBSCRIPTION, handlers: handlers, locale: "en" });
    const del = items.find((i) => i.key === "delete")!;
    expect(del.destructive).toBe(true);
    items.find((i) => i.key === "pause")!.onSelect();
    del.onSelect();
    expect(handlers.onTogglePause).toHaveBeenCalledWith(SUBSCRIPTION);
    expect(handlers.onDelete).toHaveBeenCalledWith(SUBSCRIPTION);
  });

  it("translates labels to Spanish when locale is es", () => {
    const items = integrationRowMenuItems({ translate: tIntegrations, subscription: SUBSCRIPTION, handlers: handlers, locale: "es" });
    expect(items.map((i) => i.label)).toEqual(["Pausar", "Eliminar"]);
    const paused = integrationRowMenuItems({ translate: tIntegrations, subscription: { ...SUBSCRIPTION, status: "paused" }, handlers: handlers, locale: "es" });
    expect(paused.find((i) => i.key === "pause")?.label).toBe("Reanudar");
  });
});

describe("displayTimestamp", () => {
  const BASE: AdminWebhookDeliveryResponse = {
    id: "d1",
    subscriptionId: "sub1",
    eventId: "evt1",
    topic: "post.published",
    status: "delivered",
    attempts: 1,
    nextAttemptAt: "2026-08-03T12:30:00.000Z",
    lastResponseStatus: 200,
    lastError: null,
    signedWithVersion: 1,
    createdAt: "2026-08-01T00:00:00.000Z",
    deliveredAt: null,
    deadAt: "2026-08-04T15:45:00.000Z",
  };

  it("prefers deliveredAt when present", () => {
    const delivered = { ...BASE, deliveredAt: "2026-08-02T00:00:00.000Z" };
    expect(displayTimestamp({ delivery: delivered, viewerTimeZone: VIEWER_TIME_ZONE }, {})).not.toBe(displayTimestamp({ delivery: BASE, viewerTimeZone: VIEWER_TIME_ZONE }, {}));
    expect(displayTimestamp({ delivery: delivered, viewerTimeZone: VIEWER_TIME_ZONE }, {})).toBe("2026-08-02 00:00");
  });

  it("falls back to createdAt when deliveredAt is null (never delivered)", () => {
    expect(displayTimestamp({ delivery: BASE, viewerTimeZone: VIEWER_TIME_ZONE }, {})).toBeTruthy();
    expect(displayTimestamp({ delivery: BASE, viewerTimeZone: VIEWER_TIME_ZONE }, {})).toBe("2026-08-01 00:00");
  });
});
