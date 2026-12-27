import { resolveAdminByokFooterStatusLine } from "../use-admin-execution-credential.hooks";
import { resolveByokFooterStatusLine } from "@jini-ai/integrations/react/admin-credentials/byok-footer-status";
import { useExecutionCredential } from "@jini-ai/ui";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ByokConfig } from "@jini-ai/core/contracts/execution";
import type { AdminExecutionCredential, AdminExecutionCredentialPatch } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import { ApiError as FakeApiError } from "../../lib/admin-http/request";
import { resetSettingsRefreshBus } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import type { AdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";

/**
 * @file Covers the four owner-required behaviors for the admin's own BYOK credential UI (Bug 7),
 * plus (2026-08-10) the cross-mount staleness fix documented in the hook's own "Cross-mount
 * staleness" doc comment:
 *
 * 1. The one-time migration prompt: shown when a legacy `localStorage` key is found and nothing is
 *    stored server-side yet; a confirm PUTs it and clears local storage ONLY on success; a decline
 *    leaves local storage untouched.
 * 2. Save success clears the local (in-memory) key and reflects the new masked/isSet state.
 * 3. Save FAILURE leaves the local key intact — never silently lost.
 * 4. Write-only display: the hook never surfaces a real key anywhere in its state, only
 *    `isSet`/`masked`.
 * 5. Cross-mount: a save/migrate in one mounted instance is observed by a SEPARATE, independently
 *    mounted instance of this same hook, without either remounting.
 *
 * All five drive `useWiredAdminExecutionCredential` through the real API adapter and a fetch fake
 * (below), so endpoint binding and error conversion stay in the exercised flow. The
 * `describe("injected port …")` block at the end of this file is new: it drives the bare
 * `useAdminExecutionCredential` against `createFakeAdminExecutionCredentialPort` directly, with NO
 * `vi.mock("../../lib/api", ...)` — see `admin-execution-credential-port.hooks.ts`'s file header for
 * what is and is not injected and why.
 */

const getAdminExecutionCredential = vi.fn();
const setAdminExecutionCredential = vi.fn();

import {
  useAdminExecutionCredential,
  useWiredAdminExecutionCredential,
} from "../use-admin-execution-credential.hooks";
import { createFakeAdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";

const footerCopy = {
  saving: "Saving…",
  saved: "Saved to the server, encrypted.",
  otherEndpoint: "Your saved key is for a different provider. Paste a key for this one.",
  stored: "Stored on the server, encrypted. Paste a new key to replace it.",
  enterKey: "Paste your key, then press Save key.",
};

const LEGACY_STORAGE_KEY = "tovu:execution-credentials:v1";

function byok(overrides: Partial<ByokConfig> = {}): ByokConfig {
  return {
    protocol: "anthropic",
    providerId: "anthropic",
    apiKey: "",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    ...overrides,
  };
}

function unsetView(): AdminExecutionCredential {
  return { isSet: false, masked: null, protocol: "anthropic", providerId: null, baseUrl: null, model: null, maxTokens: null, updatedAt: null };
}

function setView(overrides: Partial<AdminExecutionCredential> = {}): AdminExecutionCredential {
  return { isSet: true, masked: "••••test", protocol: "anthropic", providerId: "anthropic", baseUrl: null, model: "claude-sonnet-4-5", maxTokens: null, updatedAt: "2026-08-05T00:00:00.000Z", ...overrides };
}

beforeEach(() => {
  window.localStorage.clear();
  getAdminExecutionCredential.mockReset().mockResolvedValue({ data: unsetView() });
  setAdminExecutionCredential.mockReset();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/settings/effective?namespace=core.language")) {
      expect(method).toBe("GET");
      return Response.json({ data: [] });
    }
    const credentialUrl = new URL(url, "https://example.test");
    expect(credentialUrl.pathname).toMatch(/\/assistant\/execution-credential$/);
    expect(["GET", "PUT"]).toContain(method);
    if (method === "GET") expect(credentialUrl.searchParams.has("providerId")).toBe(true);
    try {
      const body = method === "GET"
        ? await getAdminExecutionCredential()
        : await setAdminExecutionCredential(JSON.parse(String(init?.body)));
      return Response.json(body);
    } catch (error) {
      if (!(error instanceof FakeApiError)) throw error;
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
  }));
});

afterEach(() => {
  window.localStorage.clear();
  // The bus is a module-level singleton — without this, a hook instance from one test that never
  // unmounted (or unmounted after this file's own cleanup ran) could leave a stale listener that
  // fires into a later test's unrelated assertions.
  resetSettingsRefreshBus();
  vi.unstubAllGlobals();
});

describe("useAdminExecutionCredential — host error copy", () => {
  it.each([
    [new FakeApiError({ message: "Use a supported model.", status: 400 }, { code: "EXECUTION_CREDENTIAL_VALIDATION_ERROR" }), "Use a supported model."],
    [new FakeApiError({ message: "", status: 400 }, { code: "EXECUTION_CREDENTIAL_VALIDATION_ERROR" }), "That value was rejected."],
    [new FakeApiError({ message: "unrecognized failure", status: 409 }, { code: "OTHER_CODE" }), "unrecognized failure"],
    [new Error("credential storage unavailable"), "failed to save the key"], // plain Error redacted (f4b1a253)
    [null, "failed to save the key"],
  ])("preserves or supplies the operator message for %s", async (error, message) => {
    const port = createFakeAdminExecutionCredentialPort({ onSave: () => { throw error; } });
    const onByokChange = vi.fn();
    const { result } = renderHook(() => useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-keep-this-key" }), onByokChange }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}));
    await waitFor(() => expect(result.current.stored).toEqual(unsetView()));
    await act(async () => { await result.current.saveKey(); });
    expect(result.current.saveState).toEqual({ status: "error", message });
    expect(port.current).toEqual(unsetView());
    expect(onByokChange).not.toHaveBeenCalled();
  });
});

describe("useAdminExecutionCredential — write-only display", () => {
  it("never exposes a real key — only isSet/masked, both from the server's own view", async () => {
    getAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••wxyz" }) });
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));

    await waitFor(() => expect(result.current.apiKeyStoredExternally).toBe(true));
    expect(result.current.apiKeyPlaceholder).toBe("••••wxyz");
    // `stored` — the server's own read model — carries no `apiKey` field at all; the intentional
    // write-only signal fields (`apiKeyStoredExternally`/`apiKeyPlaceholder`) are named with the
    // substring but never hold the real key, only a boolean and a masked tail.
    expect(Object.keys(result.current.stored ?? {})).not.toContain("apiKey");
    expect(result.current.apiKeyPlaceholder).not.toMatch(/^sk-/);
  });

  it("apiKeyPlaceholder is undefined and apiKeyStoredExternally is false when nothing is stored", async () => {
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.stored).not.toBeNull());
    expect(result.current.apiKeyStoredExternally).toBe(false);
    expect(result.current.apiKeyPlaceholder).toBeUndefined();
  });
});

describe("useAdminExecutionCredential — save success", () => {
  it("clears the local key (via onByokChange) and reflects the new masked/isSet state", async () => {
    setAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••abcd" }) });
    // A save now also publishes a same-tab settings-refresh (Finding 2 fix: closes the cross-mount
    // staleness gap), which re-reads through `getAdminExecutionCredential` a second time. A real
    // server's GET reflects the just-committed PUT, so the mock does too — `mockResolvedValueOnce`
    // covers the initial mount GET, `mockResolvedValue` after it covers every later call.
    getAdminExecutionCredential.mockResolvedValueOnce({ data: unsetView() }).mockResolvedValue({ data: setView({ masked: "••••abcd" }) });
    const onByokChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ b }) => useWiredAdminExecutionCredential({ byok: b, onByokChange }),
      { initialProps: { b: byok({ apiKey: "sk-typed-key" }) } },
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    // The key and NOTHING else, since the two-button split (2026-09-02). protocol/model moved to
    // `saveSettings` — see the "two buttons write disjoint patches" block at the end of this file.
    expect(setAdminExecutionCredential).toHaveBeenCalledWith({ apiKey: "sk-typed-key" });
    const writes = vi.mocked(fetch).mock.calls.filter(([, request]) => request?.method === "PUT");
    expect(writes).toHaveLength(1);
    expect(new URL(String(writes[0]?.[0]), "https://example.test").searchParams.get("providerId")).toBe("anthropic");
    expect(onByokChange).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "" }));
    expect(result.current.saveState).toEqual({ status: "saved" });
    expect(result.current.apiKeyStoredExternally).toBe(true);
    expect(result.current.apiKeyPlaceholder).toBe("••••abcd");
    rerender({ b: byok({ apiKey: "sk-typed-key" }) }); // no-op, keeps the linter quiet about unused rerender
  });

  it("no longer performs a protocol/model-only save — a blank field writes nothing at all", async () => {
    // REVERSAL, recorded deliberately (owner ruling, 2026-09-02). This case used to assert that a
    // blank field with a key stored still PUT the protocol/model fields, with `apiKey` omitted. The
    // owner's rule is now narrower: Save key's only job is to write the key, so a blank field is a
    // no-op, not a partial save.
    //
    // No capability is lost. The admin's protocol/model/baseUrl live in the `core.execution` LEDGER
    // and are persisted by `use-admin-execution-mode.hooks.ts`'s `useSettingsSlice` on their own
    // save path — changing a model without retyping a key still works, it just never depended on
    // this button. The credential ROW's companion columns (the server-side fallback for an
    // empty-field browser) are written by `saveSettings`, the second button of the 2026-09-02 split;
    // they no longer ride along on a key save at all.
    getAdminExecutionCredential.mockResolvedValue({ data: setView() }); // already stored
    const onByokChange = vi.fn();
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok({ apiKey: "", model: "claude-opus-5" }), onByokChange }));
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

    await act(async () => {
      await result.current.saveKey();
    });

    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
    expect(onByokChange).not.toHaveBeenCalled();
  });

  it("canSaveKey goes false the moment a typed key is cleared, even with a key already stored", async () => {
    // The owner's exact reported sequence (2026-09-02): start typing a key, change your mind, clear
    // the field. `dirty` is true and a key IS stored, and the old rule (`hasUsableAdminKey`, whose
    // stored arm answers a DIFFERENT question) left Save key enabled over an empty field — offering
    // to write nothing. Driven through a rerender rather than two separate mounts, because the bug
    // is about the transition: a never-touched blank field was already handled, a cleared one was not.
    getAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••mw4w" }) });
    const { result, rerender } = renderHook(
      ({ b }) => useWiredAdminExecutionCredential({ byok: b, onByokChange: vi.fn() }),
      { initialProps: { b: byok({ apiKey: "AIza-typed-then-regretted" }) } },
    );
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));
    expect(result.current.canSaveKey, "a typed key is of course saveable").toBe(true);

    rerender({ b: byok({ apiKey: "" }) });

    expect(result.current.canSaveKey, "the field was cleared — there is nothing left to write").toBe(false);
    // The stored key is untouched by any of this; clearing the FIELD is not clearing the CREDENTIAL.
    expect(result.current.apiKeyStoredExternally).toBe(true);
    expect(result.current.apiKeyPlaceholder).toBe("••••mw4w");
  });

  it("treats a whitespace-only field as blank for canSaveKey, with a key stored", async () => {
    getAdminExecutionCredential.mockResolvedValue({ data: setView() });
    const { result } = renderHook(() =>
      useWiredAdminExecutionCredential({ byok: byok({ apiKey: "   \t   " }), onByokChange: vi.fn() }),
    );
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

    expect(result.current.canSaveKey).toBe(false);
  });

  it("saveKey sends nothing when the field is blank but a key is stored", async () => {
    // The guard and the button read the same rule, so a blank field cannot reach the server even if
    // something called saveKey directly. Without this, tightening only the button would leave the
    // keyless write path alive one layer down.
    getAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••mw4w" }) });
    const { result } = renderHook(() =>
      useWiredAdminExecutionCredential({ byok: byok({ apiKey: "" }), onByokChange: vi.fn() }),
    );
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

    await act(async () => {
      await result.current.saveKey();
    });

    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
    expect(result.current.apiKeyPlaceholder, "the stored key is left exactly as it was").toBe("••••mw4w");
  });

  it("saveKey is a no-op when nothing is typed and nothing is stored", async () => {
    const onByokChange = vi.fn();
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok({ apiKey: "" }), onByokChange }));
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
    expect(result.current.saveState).toEqual({ status: "idle" });
  });
});

describe("useAdminExecutionCredential — cross-mount staleness (Finding 2)", () => {
  it.each(["saveSettings", "migrateLegacyKey"] as const)(
    "%s refreshes the stored view in another mounted instance",
    async (action) => {
      if (action === "migrateLegacyKey") {
        window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
      }
      let row = action === "saveSettings" ? setView({ model: "old-model" }) : unsetView();
      getAdminExecutionCredential.mockImplementation(async () => ({ data: row }));
      setAdminExecutionCredential.mockImplementation(async () => {
        row = setView({ model: "new-model", masked: "••••gacy" });
        return { data: row };
      });
      const a = renderHook(() => useWiredAdminExecutionCredential({ byok: byok({ model: "new-model" }), onByokChange: vi.fn() }));
      const b = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
      await waitFor(() => expect(a.result.current.stored).toEqual(row));
      await waitFor(() => expect(b.result.current.stored).toEqual(row));
      if (action === "migrateLegacyKey") {
        await waitFor(() => expect(a.result.current.legacyKey).toBe("sk-legacy"));
      }
      expect(b.result.current.stored?.model).not.toBe("new-model");

      await act(async () => { await a.result.current[action](); });

      await waitFor(() => expect(b.result.current.stored).toEqual(setView({ model: "new-model", masked: "••••gacy" })));
      expect(b.result.current.apiKeyPlaceholder).toBe("••••gacy");
      a.unmount();
      b.unmount();
    },
  );

  it("a save in one mounted instance refreshes a SEPARATE, independently mounted instance — neither remounts", async () => {
    // Models `SettingsUi.tsx` and `AiAssistant.tsx` each mounting this hook independently over the
    // same server-side credential row — exactly the scenario the hook's own "Cross-mount staleness"
    // doc comment describes. Both start with nothing stored.
    getAdminExecutionCredential.mockResolvedValue({ data: unsetView() });
    const a = renderHook(() => useWiredAdminExecutionCredential({ byok: byok({ apiKey: "sk-typed-key" }), onByokChange: vi.fn() }));
    const b = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(a.result.current.stored).not.toBeNull());
    await waitFor(() => expect(b.result.current.stored).not.toBeNull());
    expect(b.result.current.apiKeyStoredExternally).toBe(false);

    // From here, any GET reflects the save `a` is about to make — a real server's GET reflects the
    // just-committed PUT, so the mock does too (same reasoning the "save success" tests above use).
    setAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••live" }) });
    getAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••live" }) });

    await act(async () => {
      await a.result.current.saveKey();
    });

    // `a` — the instance that made the write — is correct immediately; this much already worked
    // before this fix.
    expect(a.result.current.apiKeyStoredExternally).toBe(true);

    // `b` made no write of its own. Before this fix, nothing ever told it the row changed, so it
    // would sit on `apiKeyStoredExternally: false` for the rest of its mounted life (in the real
    // app, that is `AssistantDock`'s copy, which never remounts for the whole session).
    await waitFor(() => expect(b.result.current.apiKeyStoredExternally).toBe(true));
    expect(b.result.current.apiKeyPlaceholder).toBe("••••live");

    a.unmount();
    b.unmount();
  });

  it("an unrelated namespace publish does not trigger a pointless refetch", async () => {
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.stored).not.toBeNull());
    getAdminExecutionCredential.mockClear();

    const { publishSettingsRefresh } = await import("@jini-ai/admin/shell/lib/settings-refresh-bus");
    await act(async () => {
      publishSettingsRefresh(["core.presentation"]);
    });

    expect(getAdminExecutionCredential).not.toHaveBeenCalled();
  });
});

describe("useAdminExecutionCredential — save FAILURE leaves the local key intact", () => {
  it("a rejected save reports an error and does NOT clear the typed key", async () => {
    setAdminExecutionCredential.mockRejectedValue(new FakeApiError({ message: "no site key", status: 503 }, { code: "SECRET_STORE_UNCONFIGURED" }));
    const onByokChange = vi.fn();
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok({ apiKey: "sk-typed-key" }), onByokChange }));
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    expect(result.current.saveState.status).toBe("error");
    expect((result.current.saveState as { message: string }).message).toMatch(/no site key/i);
    // The local field was never told to clear — the caller's `byok.apiKey` (and therefore whatever
    // it renders) is untouched by a failed save.
    expect(onByokChange).not.toHaveBeenCalled();
  });
});

describe("useAdminExecutionCredential — one-time migration prompt", () => {
  it("offers migration when a legacy localStorage key exists and nothing is stored yet", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy", savedByProviderId: {} }));
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));

    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));
  });

  it("does NOT offer migration when a credential is already stored server-side, even with a legacy key present", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    getAdminExecutionCredential.mockResolvedValue({ data: setView() });
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));

    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));
    expect(result.current.legacyKey).toBeNull();
  });

  it("does not offer migration when localStorage has nothing", async () => {
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.stored).not.toBeNull());
    expect(result.current.legacyKey).toBeNull();
  });

  it("confirming migration PUTs the legacy key and clears localStorage ONLY after the PUT succeeds", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    setAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••gacy" }) });
    // Same reasoning as the "save success" test above: a migration also publishes a same-tab
    // settings-refresh now, which re-reads through `getAdminExecutionCredential` a second time.
    getAdminExecutionCredential.mockResolvedValueOnce({ data: unsetView() }).mockResolvedValue({ data: setView({ masked: "••••gacy" }) });
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    await act(async () => {
      await result.current.migrateLegacyKey();
    });

    expect(setAdminExecutionCredential).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "sk-legacy" }));
    expect(window.localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
    expect(result.current.legacyKey).toBeNull();
    expect(result.current.apiKeyStoredExternally).toBe(true);
  });

  it("a FAILED migration save leaves localStorage untouched and the prompt still showing — no auto-clear", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    setAdminExecutionCredential.mockRejectedValue(new FakeApiError({ message: "no site key", status: 503 }, { code: "SECRET_STORE_UNCONFIGURED" }));
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    await act(async () => {
      await result.current.migrateLegacyKey();
    });

    expect(window.localStorage.getItem(LEGACY_STORAGE_KEY)).not.toBeNull();
    expect(result.current.legacyKey).toBe("sk-legacy");
    expect(result.current.saveState.status).toBe("error");
  });

  it("declining the prompt does not touch localStorage or upload anything", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    const { result } = renderHook(() => useWiredAdminExecutionCredential({ byok: byok(), onByokChange: vi.fn() }));
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    act(() => {
      result.current.dismissLegacyPrompt();
    });

    expect(result.current.legacyKey).toBeNull();
    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LEGACY_STORAGE_KEY)).not.toBeNull();
  });
});

/**
 * `useWiredX` dependency-injection conversion — `useAdminExecutionCredential` driven directly
 * against `createFakeAdminExecutionCredentialPort`, with NO `vi.mock("../../lib/api", ...)`
 * exercised (it stays hoisted at the top of this file for the suite above, but every assertion here
 * also checks it was never called — the actual proof the injection replaces it rather than just
 * sitting unused alongside it). `localStorage` and `settings-refresh-bus` are used directly, real
 * jsdom / real bus — see `admin-execution-credential-port.hooks.ts`'s file header for why those two
 * are deliberately NOT part of the injected port.
 */
describe("injected port — useAdminExecutionCredential with no lib/api mock", () => {
  it("loads via the injected port, never touching the mocked lib/api", async () => {
    const port = createFakeAdminExecutionCredentialPort({
      stored: setView({ masked: "••••live" }),
    });
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok(), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );

    await waitFor(() => expect(result.current.stored).not.toBeNull());
    expect(result.current.apiKeyStoredExternally).toBe(true);
    expect(result.current.apiKeyPlaceholder).toBe("••••live");
    expect(getAdminExecutionCredential).not.toHaveBeenCalled();
  });

  it("saveKey writes through the injected port and clears the typed field", async () => {
    const port = createFakeAdminExecutionCredentialPort();
    const onByokChange = vi.fn();
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-typed" }), onByokChange }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    expect(port.saveCalls).toEqual([{ apiKey: "sk-typed", protocol: "anthropic", providerId: "anthropic", baseUrl: "https://api.anthropic.com" }]);
    expect(onByokChange).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "" }));
    expect(result.current.apiKeyStoredExternally).toBe(true);
    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
  });

  it("a save the port rejects surfaces an error and never clears the typed field", async () => {
    const port = createFakeAdminExecutionCredentialPort({
      onSave: () => {
        throw new FakeApiError({ message: "no site key", status: 503 }, { code: "SECRET_STORE_UNCONFIGURED" });
      },
    });
    const onByokChange = vi.fn();
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-typed" }), onByokChange }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    expect(result.current.saveState.status).toBe("error");
    expect((result.current.saveState as { message: string }).message).toMatch(/no site key/i);
    expect(onByokChange).not.toHaveBeenCalled();
    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
  });

  it("migrateLegacyKey writes the legacy key through the injected port and clears localStorage only after it resolves", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    const port = createFakeAdminExecutionCredentialPort();
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok(), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    await act(async () => {
      await result.current.migrateLegacyKey();
    });

    expect(port.saveCalls).toEqual([expect.objectContaining({ apiKey: "sk-legacy" })]);
    expect(window.localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
    expect(result.current.legacyKey).toBeNull();
    expect(setAdminExecutionCredential).not.toHaveBeenCalled();
  });
});

/**
 * The two-button split (owner ruling, 2026-09-02). One overloaded control used to write the key AND
 * the row's non-secret companion fields, which is why pressing it over a blank field could report
 * "Saved to the server, encrypted." about a key that was never sent. Each button now writes exactly
 * one thing, and these two cases are the contract for that: what each patch MUST carry, and — more
 * importantly — what it must NOT.
 */
/**
 * S1 (plan-components.md, 2026-09-20): `saveKey`'s post-await `onByokChange({ ...byok, apiKey: "" })`
 * closed over `byok` as it stood at the moment the button was PRESSED, so a provider chip click, a
 * model edit, or a newly typed key made while the save was in flight was reverted to the click-time
 * config when the response landed — and the ledger slice then autosaved that revert.
 */
describe("saveKey — edits made while the save is in flight survive", () => {
  it("a model change made mid-flight is preserved when the field still holds the saved key", async () => {
    let releaseSave: ((view: AdminExecutionCredential) => void) | null = null;
    const port: AdminExecutionCredentialPort = {
      async loadAdminExecutionCredential() {
        return { isSet: false, masked: null, protocol: "anthropic", providerId: null, baseUrl: null, model: null, maxTokens: null, updatedAt: null };
      },
      saveAdminExecutionCredential() {
        return new Promise<AdminExecutionCredential>((resolve) => {
          releaseSave = resolve;
        });
      },
    };
    const onByokChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ b }: { b: ByokConfig }) => useAdminExecutionCredential({ input: { byok: b, onByokChange }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { b: byok({ apiKey: "sk-a1b2c3", model: "m1" }) } },
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    act(() => {
      void result.current.saveKey();
    });
    // `saveKey` queues onto the write lane rather than calling the port synchronously (F1), so wait
    // for the queued task to actually reach the port before rerendering — otherwise the rerender
    // below would race the task's own start instead of landing mid-flight.
    await waitFor(() => expect(releaseSave).not.toBeNull());
    // The operator switches the model while the save is still in flight. The field still holds
    // exactly the key that was sent.
    rerender({ b: byok({ apiKey: "sk-a1b2c3", model: "m2" }) });

    await act(async () => {
      releaseSave!({ isSet: true, masked: "••••b2c3", protocol: "anthropic", providerId: "anthropic", baseUrl: null, model: "m2", maxTokens: null, updatedAt: new Date(0).toISOString() });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.saveState.status).toBe("saved"));

    expect(onByokChange).toHaveBeenLastCalledWith(expect.objectContaining({ model: "m2", apiKey: "" }));
  });

  it("does not clear the field when the operator typed a different key while the save was in flight", async () => {
    let releaseSave: ((view: AdminExecutionCredential) => void) | null = null;
    const port: AdminExecutionCredentialPort = {
      async loadAdminExecutionCredential() {
        return { isSet: false, masked: null, protocol: "anthropic", providerId: null, baseUrl: null, model: null, maxTokens: null, updatedAt: null };
      },
      saveAdminExecutionCredential() {
        return new Promise<AdminExecutionCredential>((resolve) => {
          releaseSave = resolve;
        });
      },
    };
    const onByokChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ b }: { b: ByokConfig }) => useAdminExecutionCredential({ input: { byok: b, onByokChange }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { b: byok({ apiKey: "sk-a1b2c3" }) } },
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    act(() => {
      void result.current.saveKey();
    });
    await waitFor(() => expect(releaseSave).not.toBeNull());
    // The operator starts typing a NEW key before the first save lands.
    rerender({ b: byok({ apiKey: "sk-b2c3d4" }) });

    await act(async () => {
      releaseSave!({ isSet: true, masked: "••••b2c3", protocol: "anthropic", providerId: "anthropic", baseUrl: null, model: "claude-sonnet-4-5", maxTokens: null, updatedAt: new Date(0).toISOString() });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.saveState.status).toBe("saved"));

    expect(onByokChange).not.toHaveBeenCalled();
  });
});

describe("useAdminExecutionCredential — the two buttons write disjoint patches", () => {
  it("saveKey sends the key and its endpoint (protocol, providerId, baseUrl) and NEVER model or maxTokens", async () => {
    setAdminExecutionCredential.mockResolvedValue({ data: setView({ masked: "••••abcd" }) });
    const { result } = renderHook(() =>
      useWiredAdminExecutionCredential({
        byok: byok({ apiKey: "sk-typed-key", model: "claude-opus-5", baseUrl: "https://example.invalid", maxTokens: 4096 }),
        onByokChange: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveKey();
    });

    const [patch] = setAdminExecutionCredential.mock.calls[0] as [Record<string, unknown>];
    // A host reads `model` as "this is a full settings save", so a key save must never carry it.
    expect(patch).toEqual({ apiKey: "sk-typed-key", protocol: "anthropic", providerId: "anthropic", baseUrl: "https://example.invalid" });
    expect(Object.keys(patch)).not.toContain("model");
    expect(Object.keys(patch)).not.toContain("maxTokens");
  });

  it("saveSettings sends the non-secret fields and NEVER an apiKey property, even with a key sitting in the field", async () => {
    // Asserted as an ABSENT property, not a falsy one: `apiKey: ""` satisfies a truthiness check
    // while being exactly the write the server rejects (400) and exactly the write this button must
    // never make. A typed key in the field is the adversarial case — the old overloaded control
    // would have shipped it.
    setAdminExecutionCredential.mockResolvedValue({ data: setView({ model: "claude-opus-5" }) });
    const onByokChange = vi.fn();
    const { result } = renderHook(() =>
      useWiredAdminExecutionCredential({
        byok: byok({ apiKey: "sk-typed-key", model: "claude-opus-5", baseUrl: "https://example.invalid", maxTokens: 4096 }),
        onByokChange,
      }),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveSettings();
    });

    const [patch] = setAdminExecutionCredential.mock.calls[0] as [Record<string, unknown>];
    expect(Object.keys(patch)).not.toContain("apiKey");
    expect(patch).toEqual({
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: "https://example.invalid",
      model: "claude-opus-5",
      maxTokens: 4096,
    });
    expect(result.current.settingsSaveState).toEqual({ status: "saved" });
    // The key field is the KEY button's business — a settings save must not clear what the operator
    // is still holding there.
    expect(onByokChange).not.toHaveBeenCalled();
  });

  it("saveSettings reports its own error without touching the key button's save state", async () => {
    setAdminExecutionCredential.mockRejectedValue(new FakeApiError({ message: "boom", status: 500 }));
    const { result } = renderHook(() =>
      useWiredAdminExecutionCredential({ byok: byok({ apiKey: "sk-typed-key" }), onByokChange: vi.fn() }),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    await act(async () => {
      await result.current.saveSettings();
    });

    expect(result.current.settingsSaveState).toEqual({ status: "error", message: "boom" });
    expect(result.current.saveState).toEqual({ status: "idle" });
  });
});

// Moved from `components/__tests__/AdminByokKeyPanel.unit.test.tsx` alongside
// `resolveByokFooterStatusLine` itself (2026-09-03 relocation pass, moving derived-logic
// computations out of `.tsx` files and into their hooks) — `AdminByokKeyFooter`'s own render tests
// in that file already pin the same four cases end-to-end; this exercises the status/isStored
// combinations without a render at all.
describe("resolveByokFooterStatusLine", () => {
  it("reports 'Saving…' while saving, regardless of isStored", () => {
    expect(resolveByokFooterStatusLine({ status: "saving", isStored: false, copy: footerCopy }, {})).toBe("Saving…");
    expect(resolveByokFooterStatusLine({ status: "saving", isStored: true, copy: footerCopy }, {})).toBe("Saving…");
  });

  it("reports the saved confirmation once saved", () => {
    expect(resolveByokFooterStatusLine({ status: "saved", isStored: false, copy: footerCopy }, {})).toBe("Saved to the server, encrypted.");
  });

  it("distinguishes 'stored' from 'never stored' while idle", () => {
    expect(resolveByokFooterStatusLine({ status: "idle", isStored: true, copy: footerCopy }, {})).toBe("Stored on the server, encrypted. Paste a new key to replace it.");
    expect(resolveByokFooterStatusLine({ status: "idle", isStored: false, copy: footerCopy }, {})).toBe("Paste your key, then press Save key.");
  });

  it("returns null on error — the footer renders the error via a separate element", () => {
    expect(resolveByokFooterStatusLine({ status: "error", isStored: false, copy: footerCopy }, {})).toBeNull();
  });

  it("asks for this provider's key while idle when the stored key belongs to another endpoint", () => {
    expect(resolveByokFooterStatusLine({ status: "idle", isStored: true, copy: footerCopy }, { storedKeyIsForOtherEndpoint: true })).toBe(
      "Your saved key is for a different provider. Paste a key for this one.",
    );
    // Progress and confirmation still win: they describe the press, not the stored row.
    expect(resolveByokFooterStatusLine({ status: "saving", isStored: true, copy: footerCopy }, { storedKeyIsForOtherEndpoint: true })).toBe("Saving…");
    expect(resolveByokFooterStatusLine({ status: "saved", isStored: true, copy: footerCopy }, { storedKeyIsForOtherEndpoint: true })).toBe("Saved to the server, encrypted.");
  });

  it("translates the line it returns through t", () => {
    const t = (key: string) => `[es] ${key}`;
    expect(resolveByokFooterStatusLine({ status: "idle", isStored: true, copy: { saving: t(footerCopy.saving), saved: t(footerCopy.saved), otherEndpoint: t(footerCopy.otherEndpoint), stored: t(footerCopy.stored), enterKey: t(footerCopy.enterKey) } }, { storedKeyIsForOtherEndpoint: true })).toBe(
      "[es] Your saved key is for a different provider. Paste a key for this one.",
    );
    expect(resolveByokFooterStatusLine({ status: "idle", isStored: false, copy: { saving: t(footerCopy.saving), saved: t(footerCopy.saved), otherEndpoint: t(footerCopy.otherEndpoint), stored: t(footerCopy.stored), enterKey: t(footerCopy.enterKey) } }, { storedKeyIsForOtherEndpoint: false })).toBe("[es] Paste your key, then press Save key.");
    expect(resolveByokFooterStatusLine({ status: "error", isStored: false, copy: { saving: t(footerCopy.saving), saved: t(footerCopy.saved), otherEndpoint: t(footerCopy.otherEndpoint), stored: t(footerCopy.stored), enterKey: t(footerCopy.enterKey) } }, { storedKeyIsForOtherEndpoint: false })).toBeNull();
  });
});

/** `credentialRead` (Jini 0.7.49) tells the execution tab when the first lookup of the saved credential is done and whether a required key is still missing, so it asks for models only once it knows. */
describe("useAdminExecutionCredential — credentialRead", () => {
  it("is pending until the first lookup answers, then settled; with nothing stored and nothing typed the key is missing", async () => {
    const port = createFakeAdminExecutionCredentialPort();
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok(), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    expect(result.current.credentialRead).toEqual({ status: "pending", missingKey: false });

    await waitFor(() => expect(result.current.credentialRead?.status).toBe("settled"));
    expect(result.current.credentialRead?.missingKey).toBe(true);
  });

  it("reports no missing key once a key is stored, or typed", async () => {
    const stored = createFakeAdminExecutionCredentialPort({ stored: setView({ masked: "••••abcd" }) });
    const first = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok(), onByokChange: vi.fn() }, port: stored, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(first.result.current.credentialRead?.status).toBe("settled"));
    expect(first.result.current.credentialRead?.missingKey).toBe(false);

    const typed = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-typed" }), onByokChange: vi.fn() }, port: createFakeAdminExecutionCredentialPort(), useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(typed.result.current.credentialRead?.status).toBe("settled"));
    expect(typed.result.current.credentialRead?.missingKey).toBe(false);
  });

  it("settles even when the first lookup fails, so model discovery is not held back for ever", async () => {
    const port: AdminExecutionCredentialPort = {
      ...createFakeAdminExecutionCredentialPort(),
      loadAdminExecutionCredential: () => Promise.reject(new Error("offline")),
    };
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok(), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.credentialRead?.status).toBe("settled"));
  });
});

/**
 * Owner repro 2026-09-13 (`owner-screenshots-2026-09-13/29-*.png`): the Admin AI Assistant tab holds a
 * Google key and the owner picks OpenAI. The OpenAI key field showed the Google key's mask, Test
 * connection stayed enabled, and the tab probed OpenAI with the Google key, which the server refused
 * with its raw endpoint-pin text. Same rules as the visitor tab's fix (852b83c1), now shared through
 * `@jini-ai/admin/shell/lib/stored-credential-endpoint` (bound describer in `lib/shell-collaborators.ts`).
 */
describe("useAdminExecutionCredential — provider switch while the key is stored for another endpoint", () => {
  const GOOGLE = "https://generativelanguage.googleapis.com";
  const OPENAI = "https://api.openai.com/v1";
  const ANTHROPIC = "https://api.anthropic.com";
  const googleKey = () =>
    setView({ masked: "••••mw4w", protocol: "google", providerId: "google", baseUrl: GOOGLE, model: "gemini-flash-latest" });

  it.each([
    ["OpenAI", "openai", OPENAI],
    ["Anthropic", "anthropic", ANTHROPIC],
  ] as const)(
    "picking %s with nothing typed: no probe may use the Google key, its mask is hidden, the key line asks for this provider's key",
    async (_label, protocol, baseUrl) => {
      const port = createFakeAdminExecutionCredentialPort({ stored: googleKey() });
      const { result } = renderHook(() =>
        useAdminExecutionCredential({ input: { byok: byok({ protocol, providerId: protocol, baseUrl }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
      );
      await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

      expect(result.current.storedKeyIsForOtherEndpoint).toBe(true);
      // Feeds `ExecutionTab`'s discovery gate; `apiKeyStoredExternally` is what keeps Test connection
      // disabled until a key for this provider is typed.
      expect(result.current.canDiscoverModels).toBe(false);
      expect(result.current.apiKeyStoredExternally).toBe(false);
      expect(result.current.apiKeyPlaceholder).toBeUndefined();
      expect(resolveByokFooterStatusLine({ status: "idle", isStored: true, copy: footerCopy }, { storedKeyIsForOtherEndpoint: result.current.storedKeyIsForOtherEndpoint })).toBe(
        "Your saved key is for a different provider. Paste a key for this one.",
      );
    },
  );

  it("on Google itself the stored key still counts: mask shown, discovery and Test connection allowed", async () => {
    const port = createFakeAdminExecutionCredentialPort({ stored: googleKey() });
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ protocol: "google", providerId: "google", baseUrl: GOOGLE }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

    expect(result.current.storedKeyIsForOtherEndpoint).toBe(false);
    expect(result.current.canDiscoverModels).toBe(true);
    expect(result.current.apiKeyStoredExternally).toBe(true);
    expect(result.current.apiKeyPlaceholder).toBe("••••mw4w");
  });

  it("follows the form: Google -> OpenAI hides the mask and blocks discovery; a typed OpenAI key allows both probes again", async () => {
    const port = createFakeAdminExecutionCredentialPort({ stored: googleKey() });
    const { result, rerender } = renderHook(
      ({ config }: { config: ByokConfig }) => useAdminExecutionCredential({ input: { byok: config, onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { config: byok({ protocol: "google", providerId: "google", baseUrl: GOOGLE }) } },
    );
    await waitFor(() => expect(result.current.apiKeyPlaceholder).toBe("••••mw4w"));

    rerender({ config: byok({ protocol: "openai", providerId: "openai", baseUrl: OPENAI }) });
    expect(result.current.apiKeyPlaceholder).toBeUndefined();
    expect(result.current.canDiscoverModels).toBe(false);
    expect(result.current.apiKeyStoredExternally).toBe(false);

    rerender({ config: byok({ protocol: "openai", providerId: "openai", baseUrl: OPENAI, apiKey: "sk-typed-openai" }) });
    expect(result.current.canDiscoverModels).toBe(true);
    expect(result.current.apiKeyStoredExternally).toBe(true);
    // The server still holds a Google key, so the mask stays hidden and the flag stays set.
    expect(result.current.storedKeyIsForOtherEndpoint).toBe(true);
    expect(result.current.apiKeyPlaceholder).toBeUndefined();
  });

  it("claims nothing before the stored view loads, so the server still answers for that first probe", async () => {
    const port = createFakeAdminExecutionCredentialPort({ stored: googleKey() });
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ protocol: "openai", providerId: "openai", baseUrl: OPENAI }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );

    expect(result.current.stored).toBeNull();
    expect(result.current.storedKeyIsForOtherEndpoint).toBe(false);
    expect(result.current.canDiscoverModels).toBe(true);

    // Once it loads, the verdict arrives, and `ExecutionTab` drops whatever that first probe returns.
    await waitFor(() => expect(result.current.canDiscoverModels).toBe(false));
  });
});

/**
 * F2 (plan-components.md, 2026-09-20): nothing orders the reads. A slow mount GET that resolves
 * after a save, or after the post-save refresh, overwrote the newer `stored` — the UI then said "no
 * key" for a key that actually is stored.
 */
describe("useAdminExecutionCredential — stored: an older read never overwrites a newer one", () => {
  it("a slow initial GET that resolves after a save still does not clobber the save's fresher view", async () => {
    const loads: Array<{ resolve: (view: AdminExecutionCredential) => void }> = [];
    const port: AdminExecutionCredentialPort = {
      loadAdminExecutionCredential() {
        return new Promise<AdminExecutionCredential>((resolve) => {
          loads.push({ resolve });
        });
      },
      async saveAdminExecutionCredential() {
        return {
          isSet: true,
          masked: "••••live",
          protocol: "anthropic",
          providerId: "anthropic",
          baseUrl: null,
          model: "claude-sonnet-4-5",
          maxTokens: null,
          updatedAt: new Date(0).toISOString(),
        };
      },
    };
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-new" }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    // The mount GET (load #1) is left pending on purpose.
    await waitFor(() => expect(loads.length).toBe(1));

    // The save publishes a refresh, which starts load #2 — also left pending.
    await act(async () => {
      await result.current.saveKey();
    });
    await waitFor(() => expect(loads.length).toBe(2));

    // The NEWER read (load #2, started by the save's own refresh) settles first.
    loads[1]!.resolve({
      isSet: true,
      masked: "••••live",
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: null,
      model: "claude-sonnet-4-5",
      maxTokens: null,
      updatedAt: new Date(0).toISOString(),
    });
    await waitFor(() => expect(result.current.stored?.isSet).toBe(true));

    // The OLDER read (load #1, the original mount GET) settles last, reporting stale "nothing
    // stored" — it must not win just because it happened to resolve last.
    await act(async () => {
      loads[0]!.resolve({ isSet: false, masked: null, protocol: "anthropic", providerId: null, baseUrl: null, model: null, maxTokens: null, updatedAt: null });
      await Promise.resolve();
    });

    expect(result.current.stored?.isSet).toBe(true);
  });

  it("a save that FAILS does not strand a slower read that was already in flight", async () => {
    // A failed write learned nothing about the row, so it must not supersede a read that is still
    // coming back with the row's real state — otherwise `stored` stays at its pre-load value (here
    // `null`: no key, no migration prompt) until some unrelated refresh happens to run.
    const loads: Array<{ resolve: (view: AdminExecutionCredential) => void }> = [];
    const port: AdminExecutionCredentialPort = {
      loadAdminExecutionCredential() {
        return new Promise<AdminExecutionCredential>((resolve) => {
          loads.push({ resolve });
        });
      },
      async saveAdminExecutionCredential() {
        throw new FakeApiError({ message: "boom", status: 500 });
      },
    };
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-new" }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(loads.length).toBe(1)); // the mount GET, left pending

    await act(async () => {
      await result.current.saveKey();
    });
    expect(result.current.saveState.status).toBe("error");

    await act(async () => {
      loads[0]!.resolve(setView({ masked: "••••live" }));
      await Promise.resolve();
    });

    expect(result.current.stored).toEqual(setView({ masked: "••••live" }));
  });
});

/**
 * Finding F1 (plan-components.md, 2026-09-20): the server rebuilds every credential write from the
 * row it read when the request arrived (`execution-credential-store.ts`'s `setExecutionCredential`:
 * read -> seal -> upsert the WHOLE merged record), so two of `saveKey`/`saveSettings`/
 * `migrateLegacyKey` in flight together can each merge over the same stale row and the later upsert
 * reverts the other's fields — both still answer 200. This fake server models exactly that shape,
 * so the test proves the actual data loss, not just an ordering of mock calls.
 */
function readMergeUpsertServer(initial: {
  protocol: string;
  providerId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}): {
  port: AdminExecutionCredentialPort;
  /** Releaser functions for saves currently in flight, in arrival order. A test drains this to
   *  control exactly when each save's read-merge-upsert actually lands. */
  pending: Array<() => void>;
  row: () => Record<string, unknown>;
  /** The largest number of saves this fake ever had in flight at once — `1` proves the writes were
   *  serialized; `2`+ proves they raced. */
  maxInFlight: () => number;
} {
  let row: Record<string, unknown> = { ...initial };
  let inFlight = 0;
  let maxInFlightSeen = 0;
  const pending: Array<() => void> = [];

  function toView(): AdminExecutionCredential {
    return {
      isSet: Boolean(row.apiKey),
      masked: row.apiKey ? `••••${String(row.apiKey).slice(-4)}` : null,
      protocol: row.protocol as string,
      providerId: (row.providerId as string | null) ?? null,
      baseUrl: (row.baseUrl as string | null) ?? null,
      model: (row.model as string | null) ?? null,
      maxTokens: (row.maxTokens as number | undefined) ?? null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  const port: AdminExecutionCredentialPort = {
    async loadAdminExecutionCredential() {
      return toView();
    },
    saveAdminExecutionCredential({ patch }: { patch: AdminExecutionCredentialPatch }) {
      // The "read" half, captured the instant the request ARRIVES — a real server's read happens
      // before this promise ever resolves, not when some later caller happens to release it.
      const snapshot = { ...row };
      inFlight += 1;
      maxInFlightSeen = Math.max(maxInFlightSeen, inFlight);
      return new Promise<AdminExecutionCredential>((resolve) => {
        pending.push(() => {
          // The "seal + upsert" half: the WHOLE merged record, built from the snapshot taken on
          // arrival — exactly the bug's root cause, not from whatever `row` holds at release time.
          row = { ...snapshot, ...patch };
          inFlight -= 1;
          resolve(toView());
        });
      });
    },
  };

  return { port, pending, row: () => ({ ...row }), maxInFlight: () => maxInFlightSeen };
}

describe("useAdminExecutionCredential — the three writes to the one credential row run one at a time", () => {
  it("a Save settings pressed while a migration is in flight keeps the migrated key AND the new model", async () => {
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    const server = readMergeUpsertServer({
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "model-a",
      apiKey: "",
    });
    const { result, rerender } = renderHook(
      ({ b }: { b: ByokConfig }) => useAdminExecutionCredential({ input: { byok: b, onByokChange: vi.fn() }, port: server.port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { b: byok({ model: "model-a" }) } },
    );
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    act(() => {
      void result.current.migrateLegacyKey();
    });
    rerender({ b: byok({ protocol: "openai", providerId: "openai", baseUrl: "https://api.openai.com", model: "model-b" }) });
    act(() => {
      void result.current.saveSettings();
    });

    // Release exactly twice, newest arrival first — with today's unserialized writes both are
    // already pending and this drains settings before migrate; with the fix, only one is ever
    // pending at a time and this simply drains them in the order they actually arrive.
    for (let i = 0; i < 2; i += 1) {
      await waitFor(() => expect(server.pending.length).toBeGreaterThan(0));
      server.pending.pop()!();
    }

    await waitFor(() => expect(result.current.settingsSaveState.status).toBe("saved"));

    expect(server.row()).toEqual({
      apiKey: "sk-legacy",
      protocol: "openai",
      providerId: "openai",
      baseUrl: "https://api.openai.com",
      model: "model-b",
    });
    expect(server.maxInFlight()).toBe(1);
  });

  it("a Save settings pressed while a migration is in flight never wipes the migrated key, even when the migration lands first", async () => {
    // The key-loss interleaving: unserialized, the settings PUT reads the row BEFORE the migration's
    // upsert (no key yet) and commits AFTER it, so its whole-row upsert writes the key back to empty
    // — while the migration has already deleted the browser's only copy from localStorage.
    window.localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ apiKey: "sk-legacy" }));
    const server = readMergeUpsertServer({
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "model-a",
      apiKey: "",
    });
    const { result, rerender } = renderHook(
      ({ b }: { b: ByokConfig }) => useAdminExecutionCredential({ input: { byok: b, onByokChange: vi.fn() }, port: server.port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { b: byok({ model: "model-a" }) } },
    );
    await waitFor(() => expect(result.current.legacyKey).toBe("sk-legacy"));

    act(() => {
      void result.current.migrateLegacyKey();
    });
    rerender({ b: byok({ protocol: "openai", providerId: "openai", baseUrl: "https://api.openai.com", model: "model-b" }) });
    act(() => {
      void result.current.saveSettings();
    });

    // Release OLDEST arrival first — the migration lands before the settings write.
    for (let i = 0; i < 2; i += 1) {
      await waitFor(() => expect(server.pending.length).toBeGreaterThan(0));
      server.pending.shift()!();
    }

    await waitFor(() => expect(result.current.settingsSaveState.status).toBe("saved"));

    expect(server.row()).toEqual({
      apiKey: "sk-legacy",
      protocol: "openai",
      providerId: "openai",
      baseUrl: "https://api.openai.com",
      model: "model-b",
    });
    expect(window.localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
  });

  it("Save key and Save settings pressed back to back keep both", async () => {
    const server = readMergeUpsertServer({
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "model-a",
      apiKey: "",
    });
    const { result, rerender } = renderHook(
      ({ b }: { b: ByokConfig }) => useAdminExecutionCredential({ input: { byok: b, onByokChange: vi.fn() }, port: server.port, useExecutionCredentialHook: useExecutionCredential }, {}),
      { initialProps: { b: byok({ apiKey: "sk-new-key", model: "model-a" }) } },
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    act(() => {
      void result.current.saveKey();
    });
    rerender({ b: byok({ apiKey: "sk-new-key", model: "model-b" }) });
    act(() => {
      void result.current.saveSettings();
    });

    for (let i = 0; i < 2; i += 1) {
      await waitFor(() => expect(server.pending.length).toBeGreaterThan(0));
      server.pending.pop()!();
    }

    await waitFor(() => expect(result.current.settingsSaveState.status).toBe("saved"));

    expect(server.row()).toEqual({
      apiKey: "sk-new-key",
      protocol: "anthropic",
      providerId: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "model-b",
    });
    expect(server.maxInFlight()).toBe(1);
  });

  it("a rejected write does not wedge the chain — the next queued write still runs", async () => {
    let callCount = 0;
    const port: AdminExecutionCredentialPort = {
      async loadAdminExecutionCredential() {
        return { isSet: false, masked: null, protocol: "anthropic", providerId: null, baseUrl: null, model: null, maxTokens: null, updatedAt: null };
      },
      async saveAdminExecutionCredential() {
        callCount += 1;
        if (callCount === 1) throw new FakeApiError({ message: "boom", status: 500 });
        return { isSet: true, masked: "••••bcde", protocol: "anthropic", providerId: "anthropic", baseUrl: null, model: "model-b", maxTokens: null, updatedAt: new Date(0).toISOString() };
      },
    };
    const { result } = renderHook(() =>
      useAdminExecutionCredential({ input: { byok: byok({ apiKey: "sk-abcde" }), onByokChange: vi.fn() }, port: port, useExecutionCredentialHook: useExecutionCredential }, {}),
    );
    await waitFor(() => expect(result.current.stored).not.toBeNull());

    act(() => {
      void result.current.saveKey(); // this one rejects
    });
    act(() => {
      void result.current.saveSettings(); // must still run once the rejected one settles
    });

    await waitFor(() => expect(result.current.settingsSaveState.status).toBe("saved"));
    expect(result.current.saveState.status).toBe("error");
    expect(callCount).toBe(2);
  });
});

describe("resolveAdminByokFooterStatusLine host copy", () => {
  it("uses the English stored-key message when no translator or endpoint override is supplied", () => {
    expect(resolveAdminByokFooterStatusLine({ status: "idle", isStored: true }))
      .toBe("Stored on the server, encrypted. Paste a new key to replace it.");
  });

  it("translates the warning for a key saved against another endpoint", () => {
    const translations: Record<string, string> = {
      "Your saved key is for a different provider. Paste a key for this one.": "Gespeicherter Schlüssel gehört zu einem anderen Anbieter.",
    };
    const t = (key: string) => translations[key] ?? key;

    expect(resolveAdminByokFooterStatusLine({ status: "idle", isStored: true }, { storedKeyIsForOtherEndpoint: true, t }))
      .toBe("Gespeicherter Schlüssel gehört zu einem anderen Anbieter.");
  });
});
