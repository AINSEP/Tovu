import { readApiRefusal } from "../hooks/site-key-dependencies.hooks";
import { useWiredSiteKeyRecovery } from "../hooks/site-key-dependencies.hooks";
import { act, renderHook } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminSiteKeyStatus } from "@jini-ai/core/contracts/site/site-key";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { sitesApi } from "@/features/sites/api/sites-api";
import { isSiteKeyLocked, useSiteKeyRecovery, type SiteKeyRecoveryPort } from "@jini-ai/integrations/react/site-key/hooks/use-site-key-recovery.hooks";

/**
 * @file The Site key tab's recovery controller (`use-site-key-recovery.hooks.ts`): "Paste your
 * old token" and "Start fresh" against a fake port. Refusals show the server's own sentence.
 */

afterEach(() => vi.unstubAllGlobals());

const t = (key: string): string => key;
const HEX = "ab".repeat(32);

const PREVIEW = {
  removes: 2,
  affectedWebhooks: [{ label: "Order sync", targetUrl: "https://hooks.example.test/orders" }],
  detail: "2 saved credentials can't be unlocked and will be removed. These webhooks get a new signing secret, so update their receivers: Order sync (https://hooks.example.test/orders).",
  runtimeMode: "local" as const,
};

function makePort(overrides: Partial<SiteKeyRecoveryPort> = {}): SiteKeyRecoveryPort {
  return {
    importSiteKey: vi.fn(async () => ({ outcome: "unlocked" as const, fingerprint: "fp", keyFilePath: "/k", resealed: 0, runtimeMode: "local" as const })),
    previewStartFresh: vi.fn(async () => PREVIEW),
    startFresh: vi.fn(async () => ({
      outcome: "started-fresh" as const, fingerprint: "fp2", keyFilePath: "/k", discarded: 2, kept: 0, restorePointId: "rp-1",
      affectedWebhooks: PREVIEW.affectedWebhooks, runtimeMode: "local" as const,
    })),
    ...overrides,
  };
}

function status(state: AdminSiteKeyStatus["state"]): AdminSiteKeyStatus {
  return { active: state === "mismatch" || state === "active", source: "file", keyFilePath: "/k", runtimeMode: "local", state };
}

describe("isSiteKeyLocked", () => {
  it("is true for missing-with-data and mismatch, or after generate was refused as locked", () => {
    expect(isSiteKeyLocked({ status: status("missing-with-data"), generateError: null })).toBe(true);
    expect(isSiteKeyLocked({ status: status("mismatch"), generateError: null })).toBe(true);
    expect(isSiteKeyLocked({ status: status("missing"), generateError: { kind: "locked", code: "KEY_DEPENDENT_DATA", detail: "x" } })).toBe(true);
    expect(isSiteKeyLocked({ status: status("active"), generateError: null })).toBe(false);
    expect(isSiteKeyLocked({ status: status("missing"), generateError: null })).toBe(false);
    expect(isSiteKeyLocked({ status: undefined, generateError: null })).toBe(false);
  });
});

describe("useSiteKeyRecovery — Paste your old site key", () => {
  it("unlocks with the pasted token, clears it from state, reports the result and refreshes the tab", async () => {
    const port = makePort({ importSiteKey: vi.fn(async () => ({ outcome: "unlocked" as const, fingerprint: "fp", keyFilePath: "/k", resealed: 2, runtimeMode: "local" as const })) });
    const onRecovered = vi.fn(async () => {});
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered }));

    act(() => result.current.setSiteKey(`  ${HEX}\n`));
    await act(async () => result.current.unlock());

    expect(port.importSiteKey).toHaveBeenCalledWith({ siteKey: HEX });
    expect(result.current.siteKey).toBe("");
    expect(result.current.unlockError).toBeNull();
    expect(result.current.resultMessage).toBe("Unlocked. Your saved credentials work again. 2 saved since were moved over.");
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it("shows the server's sentence when the token doesn't open anything, and keeps the input", async () => {
    const detail = "That site key does not open this site's saved credentials. Nothing was changed.";
    const port = makePort({ importSiteKey: vi.fn(async () => { throw new ApiError({ message: "SITE_KEY_DOES_NOT_OPEN", status: 409 }, { code: undefined, body: { error: "SITE_KEY_DOES_NOT_OPEN", detail } }); }) });
    const onRecovered = vi.fn();
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered }));

    act(() => result.current.setSiteKey(HEX));
    await act(async () => result.current.unlock());

    expect(result.current.unlockError).toBe(detail);
    expect(result.current.siteKey).toBe(HEX);
    expect(result.current.resultMessage).toBeNull();
    expect(onRecovered).not.toHaveBeenCalled();
  });

  it("does nothing for an empty paste", async () => {
    const port = makePort();
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: vi.fn() }));

    await act(async () => result.current.unlock());

    expect(port.importSiteKey).not.toHaveBeenCalled();
  });
});

describe("useSiteKeyRecovery — Start fresh", () => {
  it("clears an earlier preview and shows the shared error when a new preview fails", async () => {
    let fail = false;
    const port = makePort({ previewStartFresh: async () => {
      if (fail) throw new Error("Preview service unavailable");
      return PREVIEW;
    } });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: undefined }));
    await act(async () => result.current.openStartFresh());
    expect(result.current.preview).toEqual(PREVIEW);
    act(() => result.current.cancelStartFresh());
    fail = true;

    await act(async () => result.current.openStartFresh());

    expect(result.current.preview).toBeNull();
    expect(result.current.startFreshError).toBe("unknown error");
    expect(result.current.startFreshStep).toBe("confirm");
    act(() => result.current.cancelStartFresh());
    expect(result.current.startFreshError).toBeNull();
  });

  it("finishes recovery without a refresh callback", async () => {
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port: makePort(), t, onRecovered: undefined }));
    act(() => result.current.setSiteKey(HEX));
    await act(async () => result.current.unlock());
    expect(result.current.resultMessage).toBe("Unlocked. Your saved credentials work again.");
    expect(result.current.unlocking).toBe(false);
    expect(result.current.unlockError).toBeNull();
    act(() => result.current.setConfirmText("START FRESH"));
    await act(async () => result.current.startFresh());
    expect(result.current.startFreshStep).toBe("closed");
    expect(result.current.startingFresh).toBe(false);
    expect(result.current.startFreshError).toBeNull();
    expect(result.current.resultMessage).toContain("Order sync (https://hooks.example.test/orders)");
  });

  it.each([
    [new ApiError({ message: "Recovery forbidden", status: 403 }, { code: undefined, body: { detail: 42 } }), "Recovery forbidden"],
    [new ApiError({ message: "Recovery unavailable", status: 503 }), "Recovery unavailable"],
    ["unexpected refusal", "unknown error"],
  ])("uses the shared fallback for a refusal without a string detail (%s)", async (failure, message) => {
    const port = makePort({ importSiteKey: async () => {
      throw failure;
    } });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: undefined }));
    act(() => result.current.setSiteKey(HEX));
    await act(async () => result.current.unlock());
    expect(result.current.unlockError).toBe(message);
    expect(result.current.siteKey).toBe(HEX);
    expect(result.current.unlocking).toBe(false);
  });

  it("ignores a second unlock while the first token is being imported", async () => {
    const base = makePort();
    let release!: () => void;
    const imported: string[] = [];
    const port = makePort({ importSiteKey: async ({ siteKey }) => {
      imported.push(siteKey);
      await new Promise<void>(resolve => { release = resolve; });
      return base.importSiteKey({ siteKey });
    } });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: undefined }));
    act(() => result.current.setSiteKey(HEX));
    let pending!: Promise<void>;
    act(() => { pending = result.current.unlock(); });
    expect(result.current.unlocking).toBe(true);
    await act(async () => result.current.unlock());
    expect(imported).toEqual([HEX]);
    await act(async () => { release(); await pending; });
    expect(result.current.siteKey).toBe("");
    expect(result.current.unlocking).toBe(false);
  });

  it("disables confirmation while starting fresh and ignores repeat confirmation", async () => {
    const base = makePort();
    let release!: () => void;
    const confirmations: string[] = [];
    const port = makePort({ startFresh: async ({ confirm }) => {
      confirmations.push(confirm);
      await new Promise<void>(resolve => { release = resolve; });
      return base.startFresh({ confirm });
    } });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: undefined }));
    await act(async () => result.current.openStartFresh());
    act(() => result.current.setConfirmText("START FRESH"));
    let pending!: Promise<void>;
    act(() => { pending = result.current.startFresh(); });
    expect(result.current.startingFresh).toBe(true);
    expect(result.current.canConfirmStartFresh).toBe(false);
    await act(async () => result.current.startFresh());
    expect(confirmations).toEqual(["START FRESH"]);
    await act(async () => { release(); await pending; });
    expect(result.current.startingFresh).toBe(false);
    expect(result.current.confirmText).toBe("");
  });

  it("reports completion without receiver-update instructions when no webhooks were affected", async () => {
    const port = makePort({
      previewStartFresh: vi.fn(async () => ({ ...PREVIEW, affectedWebhooks: [], detail: "2 saved credentials can't be unlocked and will be removed." })),
      startFresh: vi.fn(async () => ({
        outcome: "started-fresh" as const, fingerprint: "fp2", keyFilePath: "/k", discarded: 2, kept: 0, restorePointId: "rp-1",
        affectedWebhooks: [], runtimeMode: "local" as const,
      })),
    });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: vi.fn() }));

    await act(async () => result.current.openStartFresh());
    act(() => result.current.setConfirmText("START FRESH"));
    await act(async () => result.current.startFresh());

    expect(result.current.resultMessage).toBe("Done. Re-enter any credentials that were removed.");
  });

  it("loads the preview first, confirms only on the exact phrase, then names the affected webhooks", async () => {
    const request = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(
      init?.method === "POST" ? {
        outcome: "started-fresh", fingerprint: "fp2", keyFilePath: "/k", discarded: 2, kept: 0, restorePointId: "rp-1",
        affectedWebhooks: PREVIEW.affectedWebhooks, runtimeMode: "local",
      } : PREVIEW,
    ), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => String(url).includes("/settings/effective")
      ? Promise.resolve(new Response(JSON.stringify({ data: [] }), { headers: { "content-type": "application/json" } }))
      : request(url, init));
    const onRecovered = vi.fn(async () => {});
    const { result } = renderHook(() => useWiredSiteKeyRecovery({ onRecovered }));

    await act(async () => result.current.openStartFresh());
    expect(result.current.startFreshStep).toBe("confirm");
    expect(result.current.preview?.detail).toBe(PREVIEW.detail);
    // The preview is a read: the request helper sends no `method`, so fetch issues its default GET.
    expect(request.mock.calls).toEqual([["/api/admin/v1/workspaces/workspace-local/system/site-key/start-fresh", expect.not.objectContaining({ method: expect.anything() })]]);

    act(() => result.current.setConfirmText("start fresh"));
    expect(result.current.canConfirmStartFresh).toBe(false);
    await act(async () => result.current.startFresh());
    expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);

    act(() => result.current.setConfirmText("START FRESH"));
    expect(result.current.canConfirmStartFresh).toBe(true);
    await act(async () => result.current.startFresh());

    const writes = request.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[0]).toBe("/api/admin/v1/workspaces/workspace-local/system/site-key/start-fresh");
    expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({ confirm: "START FRESH" });
    expect(result.current.startFreshStep).toBe("closed");
    expect(result.current.resultMessage).toBe(
      "Done. Re-enter any credentials that were removed. Update these webhooks' receivers with their new signing secret: Order sync (https://hooks.example.test/orders)."
    );
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it("shows the server's sentence when start fresh is refused, and keeps the confirm step open", async () => {
    const detail = "A restore point can't be made for this site's database right now, so nothing was changed.";
    const port = makePort({ startFresh: vi.fn(async () => { throw new ApiError({ message: "RESTORE_POINT_UNAVAILABLE", status: 409 }, { code: undefined, body: { error: "RESTORE_POINT_UNAVAILABLE", detail } }); }) });
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port, t, onRecovered: vi.fn() }));

    await act(async () => result.current.openStartFresh());
    act(() => result.current.setConfirmText("START FRESH"));
    await act(async () => result.current.startFresh());

    expect(result.current.startFreshError).toBe(detail);
    expect(result.current.startFreshStep).toBe("confirm");
    expect(result.current.resultMessage).toBeNull();
  });

  it("cancel closes the confirm step and clears the typed phrase", async () => {
    const { result } = renderHook(() => useSiteKeyRecovery({ describeApiError, readApiRefusal, copy: { unknownError: "unknown error" }, port: makePort(), t, onRecovered: vi.fn() }));

    await act(async () => result.current.openStartFresh());
    act(() => result.current.setConfirmText("START"));
    act(() => result.current.cancelStartFresh());

    expect(result.current.startFreshStep).toBe("closed");
    expect(result.current.confirmText).toBe("");
  });
});

describe("useWiredSiteKeyRecovery — what a paste left behind", () => {
  it("says how many saved values neither key could open", async () => {
    vi.spyOn(sitesApi, "importSiteKey").mockResolvedValue({ outcome: "unlocked", fingerprint: "fp", keyFilePath: "/k", resealed: 0, unreadable: 3, runtimeMode: "local" });
    const { result } = renderHook(() => useWiredSiteKeyRecovery({ onRecovered: undefined }));

    act(() => result.current.setSiteKey(HEX));
    await act(async () => result.current.unlock());

    expect(result.current.resultMessage).toBe("Unlocked. Your saved credentials work again. Saved values that neither key could open: 3. They were left as they were.");
  });

  it("shows the server's sentence when a file is left to rewrite", async () => {
    const detail = "The database was updated, but these files could not be: made-up-file.json (EACCES).";
    vi.spyOn(sitesApi, "importSiteKey").mockRejectedValue(new ApiError({ message: "RESEAL_UNFINISHED", status: 409 }, { code: "RESEAL_UNFINISHED", body: { error: "RESEAL_UNFINISHED", detail } }));
    const { result } = renderHook(() => useWiredSiteKeyRecovery({ onRecovered: undefined }));

    act(() => result.current.setSiteKey(HEX));
    await act(async () => result.current.unlock());

    expect(result.current.unlockError).toBe(detail);
  });
});
