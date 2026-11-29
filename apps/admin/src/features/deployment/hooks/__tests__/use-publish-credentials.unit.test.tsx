import { classifyCredentialSubmitError } from "@/lib/shell-collaborators";
import { translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { credentialDraftError } from "@/lib/credential-copy";
import { describeApiError } from "@/lib/admin-http/request";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { publishCredentialSaveErrorMessage, publishCredentialsLoadErrorMessage, publishCredentialSelectErrorMessage, publishCredentialVerifyErrorMessage } from "@jini-ai/admin/deployment/deployment-i18n";

const hooks = { useFetchQuery };
const deps = { classifyCredentialSubmitError, translateCredentialMessage, credentialDraftError, describeApiError,
  publishCredentialSaveErrorMessage, publishCredentialsLoadErrorMessage, publishCredentialSelectErrorMessage, publishCredentialVerifyErrorMessage };

import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import type { AdminPublishCredentialSummary, AdminPublishCredentialsSnapshot } from "@jini-ai/admin/security/api/security-api.types";
import { ApiError } from "@/lib/admin-http/request";
import { usePublishCredentials } from "@jini-ai/devops/deploy/react/hooks/use-publish-credentials.hooks";
import { createFakePublishCredentialsPort } from "../publish-credentials-dependencies.hooks";
import { CLOUDFLARE_PAGES_TARGET, CREDENTIAL_TARGET_IDS, PLAIN_TARGET, PUBLISH_TARGETS } from "../../__tests__/publish-targets.fixture";

/**
 * @file `usePublishCredentials` — the Static Site tab's flat, one-row-per-provider credential state
 * and its create-or-update save flow (2026-08-15 redesign, replacing the earlier add/edit/delete/
 * default-promotion CRUD hook — see the hook's own file header). Same injected-port shape as
 * `use-static-publish.unit.test.tsx`; `StaticSiteTab.unit.test.tsx` only proves the markup wiring,
 * not the field-state and request-shape behavior this file pins.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const fakeT = (key: string): string => key;
const fakeLocale = "en";

const GH_CREDENTIAL: AdminPublishCredentialSummary = {
    credentialType: "vendor", worksFor: [],
  id: "cred-1",
  providerId: "github-pages",
  label: "default",
  configured: true,
  isDefault: true,
  createdAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-15T09:30:00.000Z",
  accountLabel: null,
};

describe("usePublishCredentials — initial load", () => {
  it("seeds rows (one per provider) and executionMode from the port's initial read", async () => {
    const snapshot: AdminPublishCredentialsSnapshot = { credentials: [GH_CREDENTIAL], executionMode: "hosted-api-only" };
    const port = createFakePublishCredentialsPort({ listCredentials: () => Promise.resolve(snapshot) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });

    await waitFor(() => expect(result.current.rows).not.toBeUndefined());
    expect(result.current.rows?.map((row) => row.providerId)).toEqual(CREDENTIAL_TARGET_IDS);
    expect(result.current.rows!.map((row) => row.providerId)).toEqual(["github-pages", "vercel", "netlify", "cloudflare-pages"]);
    expect(result.current.executionMode).toBe("hosted-api-only");
    expect(result.current.loadError).toBeNull();
  });

  it("rows stay undefined until the first load resolves", () => {
    const port = createFakePublishCredentialsPort({ listCredentials: () => new Promise(() => {}) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    expect(result.current.rows).toBeUndefined();
    expect(result.current.executionMode).toBeUndefined();
  });

  it("surfaces a rejected initial read as a translated load error, rows/executionMode stay undefined", async () => {
    const port = createFakePublishCredentialsPort({ listCredentials: () => Promise.reject(new Error("disk error")) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });

    await waitFor(() => expect(result.current.loadError).not.toBeNull());
    expect(result.current.loadError).toContain("Could not load publish credentials");
    expect(result.current.loadError).toBe("Could not load publish credentials (unknown error).");
    expect(result.current.rows).toBeUndefined();
    expect(result.current.executionMode).toBeUndefined();
  });
});

/**
 * `credentials` (the raw state `rows` is derived from) is `undefined` only in the window before the
 * initial `listCredentials()` read resolves — every setter afterward keeps it a real array forever.
 * `save`/`verify`/`credentialsForProvider` all read it through a `credentials ?? []` fallback rather
 * than an explicit "not loaded yet" guard, so calling one in that window is a real, reachable path
 * (not merely a defensive one) that treats the not-yet-loaded state as "nothing saved yet".
 */
describe("usePublishCredentials — called before the initial load resolves", () => {
  it("save() proceeds as a create (credentials ?? [] finds nothing 'existing' to update)", async () => {
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, providerId: "vercel", id: "cred-new" };
    let sentInput: { label?: string; connection?: unknown } | undefined;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => new Promise(() => {}), // never resolves
      createCredential: (input) => {
        sentInput = input;
        return Promise.resolve(created);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    expect(result.current.rows).toBeUndefined();

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    expect(sentInput).toEqual({ label: "default", connection: { providerId: "vercel", token: "vc_abc" } });
  });

  it("verify() is a no-op (credentials ?? [] finds no 'connected' row to verify)", async () => {
    const verifyCredential = vi.fn();
    const port = createFakePublishCredentialsPort({ listCredentials: () => new Promise(() => {}), verifyCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });

    await act(async () => {
      await result.current.verify("vercel");
    });
    expect(verifyCredential).not.toHaveBeenCalled();
  });

  it("credentialsForProvider returns [] rather than throwing", () => {
    const port = createFakePublishCredentialsPort({ listCredentials: () => new Promise(() => {}) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });

    expect(result.current.credentialsForProvider("vercel")).toEqual([]);
  });

  it("selectCredential proceeds (credentials ?? [] finds no current default to already match)", async () => {
    const promoted: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, isDefault: true };
    let sentId: string | undefined;
    let listCalls = 0;
    const port = createFakePublishCredentialsPort({
      // Call 1 is the bootstrap read (must stay pending so `credentials` state is still undefined
      // when selectCredential runs); call 2 is selectCredential's own direct re-fetch afterward.
      listCredentials: () => {
        listCalls += 1;
        if (listCalls === 1) return new Promise(() => {});
        return Promise.resolve({ credentials: [promoted], executionMode: "self-hosted-cli" as const });
      },
      updateCredential: ({ id }) => {
        sentId = id;
        return Promise.resolve(promoted);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    expect(result.current.rows).toBeUndefined();

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-1" });
    });
    expect(sentId).toBe("cred-1");
  });
});

describe("usePublishCredentials — row shape", () => {
  it("a provider with no saved connection shows saved: undefined and blank draft fields", async () => {
    const port = createFakePublishCredentialsPort();
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    const vercelRow = result.current.rows!.find((row) => row.providerId === "vercel")!;
    expect(vercelRow.saved).toBeUndefined();
    expect(vercelRow.values.token ?? "").toBe("");
    expect(vercelRow.values.accountId ?? "").toBe("");
    expect(vercelRow.saving).toBe(false);
    expect(vercelRow.error).toBeNull();
  });

  it("a provider with a saved connection shows it as `saved` — the connection fields themselves stay blank, never read back", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    const ghRow = result.current.rows!.find((row) => row.providerId === "github-pages")!;
    expect(ghRow.saved).toEqual(GH_CREDENTIAL);
    expect(ghRow.values.token ?? "").toBe("");
    expect(ghRow.values.accountId ?? "").toBe("");
  });

  it("with two saved connections for one provider, the row shows the DEFAULT one, never an arbitrary one", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [backup, GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    const ghRow = result.current.rows!.find((row) => row.providerId === "github-pages")!;
    expect(ghRow.saved).toEqual(GH_CREDENTIAL); // isDefault: true
  });
});

describe("usePublishCredentials — setToken / setAccountId", () => {
  it("each provider's draft fields are independent of every other provider's", async () => {
    const port = createFakePublishCredentialsPort();
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vercel-token" }));
    act(() => result.current.setField({ providerId: "netlify", fieldName: "token", value: "netlify-token" }));
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "accountId", value: "acct-1" }));

    const byProvider = Object.fromEntries(result.current.rows!.map((row) => [row.providerId, row]));
    expect(byProvider["vercel"].values.token ?? "").toBe("vercel-token");
    expect(byProvider["netlify"].values.token ?? "").toBe("netlify-token");
    expect(byProvider["github-pages"].values.token ?? "").toBe("");
    expect(byProvider["cloudflare-pages"].values.accountId ?? "").toBe("acct-1");
    expect(byProvider["cloudflare-pages"].values.token ?? "").toBe("");
  });
});

describe("usePublishCredentials — save, provider not yet connected (create)", () => {
  it("POSTs the fixed row label plus the built connection — no isDefault key, since this is the provider's first connection", async () => {
    let sentInput: { label: string; connection: unknown; isDefault?: boolean } | undefined;
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-new", providerId: "vercel" };
    const port = createFakePublishCredentialsPort({
      createCredential: (input) => {
        sentInput = input;
        return Promise.resolve(created);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    expect(sentInput).toEqual({ label: "default", connection: { providerId: "vercel", token: "vc_abc" } });
    expect(sentInput).not.toHaveProperty("isDefault");
    expect(result.current.rows!.find((row) => row.providerId === "vercel")!.saved).toEqual(created);
  });

  it("builds a cloudflare-pages connection with accountId", async () => {
    let sentInput: { label: string; connection: unknown } | undefined;
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-cf", providerId: "cloudflare-pages" };
    const port = createFakePublishCredentialsPort({
      createCredential: (input) => {
        sentInput = input;
        return Promise.resolve(created);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_tok" }));
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "accountId", value: "acct-1" }));
    await act(async () => {
      await result.current.save("cloudflare-pages");
    });

    expect(sentInput?.connection).toEqual({ providerId: "cloudflare-pages", token: "cf_tok", accountId: "acct-1" });
  });

  it("is a no-op while the row is not ready to save — never calls the port", async () => {
    const createCredential = vi.fn();
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    // token still blank.
    await act(async () => {
      await result.current.save("vercel");
    });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("cloudflare-pages stays not-ready (and never calls the port) until BOTH token and accountId are filled", async () => {
    const createCredential = vi.fn();
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_tok" }));
    await act(async () => {
      await result.current.save("cloudflare-pages");
    });
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("clears the draft token/accountId back to blank once the save resolves", async () => {
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-cf", providerId: "cloudflare-pages" };
    const port = createFakePublishCredentialsPort({ createCredential: () => Promise.resolve(created) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_tok" }));
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "accountId", value: "acct-1" }));
    await act(async () => {
      await result.current.save("cloudflare-pages");
    });

    const row = result.current.rows!.find((r) => r.providerId === "cloudflare-pages")!;
    expect(row.values.token ?? "").toBe("");
    expect(row.values.accountId ?? "").toBe("");
    expect(row.saving).toBe(false);
  });

  // terra review 2026-09-20, finding 4's sibling: the token inputs stay editable while a save is in
  // flight (only Save disables), so a success must not blank a token typed after the click — the
  // operator would read "Connected" and believe the NEW token was the one saved.
  it("keeps a token typed while the save was in flight, and clears only what was actually sent", async () => {
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-cf", providerId: "cloudflare-pages" };
    let resolveCreate!: (value: AdminPublishCredentialSummary) => void;
    const port = createFakePublishCredentialsPort({ createCredential: () => new Promise((resolve) => (resolveCreate = resolve)) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_first" }));
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "accountId", value: "acct-1" }));
    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.save("cloudflare-pages");
    });
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_second" }));
    await act(async () => {
      resolveCreate(created);
      await savePromise;
    });

    const row = result.current.rows!.find((r) => r.providerId === "cloudflare-pages")!;
    expect(row.saved?.id).toBe("cred-cf");
    expect(row.values.token ?? "").toBe("cf_second");
    expect(row.values.accountId ?? "").toBe("acct-1");
    expect(row.saving).toBe(false);
    expect(row.error).toBeNull();
  });
});

describe("usePublishCredentials — save, duplicate submit (terra #5's sibling)", () => {
  it("a second save() for the same row while the first is in flight sends nothing — no second create to collide on its label", async () => {
    const created: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-cf", providerId: "cloudflare-pages" };
    const createCredential = vi.fn().mockResolvedValue(created);
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "token", value: "cf_tok" }));
    act(() => result.current.setField({ providerId: "cloudflare-pages", fieldName: "accountId", value: "acct-1" }));

    let firstCall!: Promise<void>;
    let secondCall!: Promise<void>;
    act(() => {
      firstCall = result.current.save("cloudflare-pages");
      secondCall = result.current.save("cloudflare-pages");
    });
    await act(async () => {
      await firstCall;
      await secondCall;
    });

    expect(createCredential).toHaveBeenCalledTimes(1);
    const row = result.current.rows!.find((r) => r.providerId === "cloudflare-pages")!;
    expect(row.saved?.id).toBe("cred-cf");
    expect(row.error).toBeNull();
  });

  it("guards per row — saving one provider does not block saving another", async () => {
    const createCredential = vi.fn((input: { connection: { providerId: string } }) =>
      Promise.resolve({ ...GH_CREDENTIAL, id: `cred-${input.connection.providerId}`, providerId: input.connection.providerId } as AdminPublishCredentialSummary),
    );
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());
    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "v_tok" }));
    act(() => result.current.setField({ providerId: "netlify", fieldName: "token", value: "n_tok" }));

    await act(async () => {
      await Promise.all([result.current.save("vercel"), result.current.save("netlify")]);
    });
    expect(createCredential).toHaveBeenCalledTimes(2);
  });
});

describe("usePublishCredentials — save, provider already connected (update)", () => {
  it("PUTs to the existing DEFAULT row's id, sending only `connection` — never a label or isDefault", async () => {
    let sentId: string | undefined;
    let sentInput: { label?: string; connection?: unknown; isDefault?: boolean } | undefined;
    const updated: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, updatedAt: "2026-08-15T12:00:00.000Z" };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      updateCredential: ({ id, input }) => {
        sentId = id;
        sentInput = input;
        return Promise.resolve(updated);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "new-token" }));
    await act(async () => {
      await result.current.save("github-pages");
    });

    expect(sentId).toBe("cred-1");
    expect(sentInput).toEqual({ connection: { providerId: "github-pages", token: "new-token" } });
    expect(sentInput).not.toHaveProperty("label");
    expect(sentInput).not.toHaveProperty("isDefault");
    expect(result.current.rows!.find((row) => row.providerId === "github-pages")!.saved).toEqual(updated);
  });

  it("a blank token is never ready to save on an already-connected row — nothing to change, never calls the port", async () => {
    const updateCredential = vi.fn();
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      updateCredential,
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.save("github-pages");
    });
    expect(updateCredential).not.toHaveBeenCalled();
  });

  it("updating the default credential never touches a SIBLING credential for the same provider", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    const updated: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, updatedAt: "2026-08-15T12:00:00.000Z" };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [backup, GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      updateCredential: () => Promise.resolve(updated),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "new-token" }));
    await act(async () => {
      await result.current.save("github-pages"); // updates the DEFAULT (cred-1), not the backup
    });

    expect(result.current.credentialsForProvider("github-pages").find((c) => c.id === "cred-1")).toEqual(updated);
    expect(result.current.credentialsForProvider("github-pages").find((c) => c.id === "cred-2")).toEqual(backup);
  });

  it("preserves the row's own existing label — the replaced connection is sent without a label field at all", async () => {
    const renamedRow: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, label: "some legacy label" };
    let sentInput: { label?: string } | undefined;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [renamedRow], executionMode: "self-hosted-cli" }),
      updateCredential: ({ id: _id, input }) => {
        sentInput = input;
        return Promise.resolve(renamedRow);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "new-token" }));
    await act(async () => {
      await result.current.save("github-pages");
    });
    expect(sentInput).not.toHaveProperty("label");
  });
});

describe("usePublishCredentials — credentialsForProvider (the Static Site key-picker's data source)", () => {
  it("returns every saved connection for a provider, not just the default one", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [backup, GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    const github = result.current.credentialsForProvider("github-pages");
    expect(github.map((c) => c.id)).toEqual(["cred-2", "cred-1"]);
  });

  it("returns an empty list for a provider with nothing saved", async () => {
    const port = createFakePublishCredentialsPort();
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    expect(result.current.credentialsForProvider("vercel")).toEqual([]);
  });
});

describe("usePublishCredentials — selectCredential (the Static Site key-picker's write)", () => {
  it("PUTs isDefault: true to the chosen credential's id, then refetches the provider's list", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    const promoted: AdminPublishCredentialSummary = { ...backup, isDefault: true };
    const demoted: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, isDefault: false };
    let sentId: string | undefined;
    let sentInput: { isDefault?: boolean } | undefined;
    let listCalls = 0;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => {
        listCalls += 1;
        const credentials = listCalls === 1 ? [backup, GH_CREDENTIAL] : [demoted, promoted];
        return Promise.resolve({ credentials, executionMode: "self-hosted-cli" });
      },
      updateCredential: ({ id, input }) => {
        sentId = id;
        sentInput = input;
        return Promise.resolve(promoted);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });

    expect(sentId).toBe("cred-2");
    expect(sentInput).toEqual({ isDefault: true });
    expect(listCalls).toBe(2);
    // The row now reads the newly-promoted connection as this provider's default.
    expect(result.current.rows!.find((row) => row.providerId === "github-pages")!.saved?.id).toBe("cred-2");
  });

  it("is a no-op — never calls the port — when the chosen credential is already the default", async () => {
    const updateCredential = vi.fn();
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      updateCredential,
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-1" });
    });
    expect(updateCredential).not.toHaveBeenCalled();
  });

  it("proceeds when the provider has no default credential at all yet — 'already selected' can't be true of nothing", async () => {
    const promoted: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, isDefault: true };
    let sentId: string | undefined;
    const port = createFakePublishCredentialsPort({
      // Nothing saved for github-pages at all — `defaultCredentialForProvider` finds no current row.
      listCredentials: () => Promise.resolve({ credentials: [], executionMode: "self-hosted-cli" }),
      updateCredential: ({ id }) => {
        sentId = id;
        return Promise.resolve(promoted);
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-1" });
    });
    expect(sentId).toBe("cred-1");
  });
});

// terra review 2026-09-20, finding 1 (Critical). The server resolves a publish's credential as
// whichever row is `isDefault` WHEN the publish POST lands (`static-publish/adapter.ts`'s
// `resolvePublishCredentialForSite`) — the request carries no credential id. So a promotion or a
// connection replacement that is still in flight is a publish to the wrong account waiting to
// happen, and one that failed silently leaves the screen naming a token the server is not using.
describe("usePublishCredentials — a credential change must be observable until it settles (terra #1)", () => {
  const BACKUP: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };

  function githubRow(rows: readonly { providerId: string }[] | undefined) {
    return rows!.find((row) => row.providerId === "github-pages") as NonNullable<ReturnType<typeof usePublishCredentials>["rows"]>[number];
  }

  it("reports the promotion as pending — on the row and controller-wide — until the write settles", async () => {
    let resolveUpdate: (value: AdminPublishCredentialSummary) => void = () => {};
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL, BACKUP], executionMode: "self-hosted-cli" }),
      updateCredential: () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());
    expect(result.current.credentialChangePending).toBe(false);

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });

    expect(result.current.credentialChangePending).toBe(true);
    expect(githubRow(result.current.rows).selectingCredentialId).toBe("cred-2");

    await act(async () => {
      resolveUpdate({ ...BACKUP, isDefault: true });
      await pending;
    });
    expect(result.current.credentialChangePending).toBe(false);
    expect(githubRow(result.current.rows).selectingCredentialId).toBeNull();
  });

  it("a rejected promotion resolves, puts the exact error on that row, and leaves the old default showing", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL, BACKUP], executionMode: "self-hosted-cli" }),
      updateCredential: () => Promise.reject(new Error("network down")),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });

    const row = githubRow(result.current.rows);
    expect(row.selectError).toBe("Could not switch the publishing token (unknown error). Publishing still uses the one shown.");
    expect(row.saved?.id).toBe("cred-1");
    expect(row.selectingCredentialId).toBeNull();
    expect(result.current.credentialChangePending).toBe(false);
  });

  it("a promotion that landed shows the new default even when the refetch after it fails — the server already switched", async () => {
    let listCalls = 0;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => {
        listCalls += 1;
        return listCalls === 1
          ? Promise.resolve({ credentials: [GH_CREDENTIAL, BACKUP], executionMode: "self-hosted-cli" })
          : Promise.reject(new Error("network down"));
      },
      updateCredential: () => Promise.resolve({ ...BACKUP, isDefault: true }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });

    expect(listCalls).toBe(2);
    const row = githubRow(result.current.rows);
    expect(row.saved?.id).toBe("cred-2");
    expect(row.selectError).toBeNull();
    // The sibling the server un-defaulted is un-defaulted here too, not left claiming it as well.
    expect(result.current.credentialsForProvider("github-pages").filter((c) => c.isDefault).map((c) => c.id)).toEqual(["cred-2"]);
  });

  it("a second pick while one promotion is still in flight sends nothing — the first must settle first", async () => {
    const updateCredential = vi.fn(() => new Promise<AdminPublishCredentialSummary>(() => {}));
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL, BACKUP], executionMode: "self-hosted-cli" }),
      updateCredential,
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    // Same synchronous tick, same stale closure — exactly what a state-only guard cannot see.
    act(() => {
      void result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
      void result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });
    expect(updateCredential).toHaveBeenCalledTimes(1);
  });

  it("a connection replacement still in flight also counts — it changes which token the default row publishes with", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      updateCredential: () => new Promise(() => {}),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "ghp_new" }));
    act(() => {
      void result.current.save("github-pages");
    });
    expect(result.current.credentialChangePending).toBe(true);
  });
});

describe("usePublishCredentials — verify (the 'hit verify on the token' button the assistant's own guidance assumed existed)", () => {
  it("calls the port with the provider's connected (default) credential's id, and reflects the result on that row", async () => {
    let sentId: string | undefined;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      verifyCredential: ({ id }) => {
        sentId = id;
        return Promise.resolve({ status: "valid", message: "GitHub accepted this credential.", checkedAt: "2026-08-16T00:00:00.000Z", accountLabel: "leonaburime-ucla" });
      },
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("github-pages");
    });

    expect(sentId).toBe("cred-1");
    const row = result.current.rows!.find((r) => r.providerId === "github-pages")!;
    expect(row.verification?.status).toBe("valid");
    expect(row.verifying).toBe(false);
    expect(row.verifyError).toBeNull();
  });

  it("a 'valid' result carrying an accountLabel heals it onto the row's SAVED summary — durable across a re-render, not just the transient result", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      verifyCredential: () =>
        Promise.resolve({ status: "valid", message: "GitHub accepted this credential.", checkedAt: "2026-08-16T00:00:00.000Z", accountLabel: "leonaburime-ucla" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.saved?.accountLabel).toBeNull();

    await act(async () => {
      await result.current.verify("github-pages");
    });

    expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.saved?.accountLabel).toBe("leonaburime-ucla");
  });

  it("healing the verified credential's accountLabel never touches a SIBLING credential for the same provider", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [backup, GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      verifyCredential: () =>
        Promise.resolve({ status: "valid", message: "GitHub accepted this credential.", checkedAt: "2026-08-16T00:00:00.000Z", accountLabel: "leonaburime-ucla" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("github-pages"); // verifies the DEFAULT (cred-1), not the backup
    });

    expect(result.current.credentialsForProvider("github-pages").find((c) => c.id === "cred-1")!.accountLabel).toBe("leonaburime-ucla");
    expect(result.current.credentialsForProvider("github-pages").find((c) => c.id === "cred-2")).toEqual(backup);
  });

  it("a result with NO accountLabel leaves whatever the row already had alone — only a truthy finding heals forward", async () => {
    const alreadyLabeled: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, accountLabel: "leonaburime-ucla" };
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [alreadyLabeled], executionMode: "self-hosted-cli" }),
      verifyCredential: () => Promise.resolve({ status: "unreachable", message: "Could not reach GitHub to verify this credential.", checkedAt: "2026-08-16T00:00:00.000Z" }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("github-pages");
    });

    expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.saved?.accountLabel).toBe("leonaburime-ucla");
  });

  it("is a no-op — never calls the port — when this provider has nothing saved to verify", async () => {
    const verifyCredential = vi.fn();
    const port = createFakePublishCredentialsPort({ verifyCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("vercel");
    });
    expect(verifyCredential).not.toHaveBeenCalled();
    // Without the early `if (!connected) return`, execution would still reach `connected.id` on
    // `undefined` — a TypeError caught by the surrounding try/catch, which would ALSO leave
    // verifyCredential uncalled, silently masking a missing guard. Assert the row itself stays
    // completely untouched (in particular no translated verifyError from that caught crash) so a
    // removed guard is distinguishable from a present one.
    const row = result.current.rows!.find((r) => r.providerId === "vercel")!;
    expect(row.verifying).toBe(false);
    expect(row.verifyError).toBeNull();
    expect(row.verification).toBeUndefined();
  });

  it("a rejected first verify surfaces a translated, per-row verifyError without inventing a verification result", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      verifyCredential: () => Promise.reject(new Error("network down")),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("github-pages");
    });

    const row = result.current.rows!.find((r) => r.providerId === "github-pages")!;
    expect(row.verifyError).toContain("Could not verify this token");
    expect(row.verifyError).toBe("Could not verify this token (unknown error).");
    expect(row.verifying).toBe(false);
    expect(row.verification).toBeUndefined();
  });

  it("a rejected re-verify retains the previous verification result alongside the transport error", async () => {
    const verification = { status: "valid" as const, message: "GitHub accepted this credential.", checkedAt: "2026-08-16T00:00:00.000Z" };
    const verifyCredential = vi.fn().mockResolvedValueOnce(verification).mockRejectedValueOnce(new Error("network down"));
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL], executionMode: "self-hosted-cli" }),
      verifyCredential,
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => { await result.current.verify("github-pages"); });
    expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.verification).toEqual(verification);
    await act(async () => { await result.current.verify("github-pages"); });

    const row = result.current.rows!.find((r) => r.providerId === "github-pages")!;
    expect(row.verification).toEqual(verification);
    expect(row.verifyError).toContain("Could not verify this token");
    expect(row.verifyError).toBe("Could not verify this token (unknown error).");
    expect(row.verifying).toBe(false);
    expect(verifyCredential).toHaveBeenCalledTimes(2);
  });

  it("an in-flight verify sets verifying: true on that row only, never touching a sibling provider's row", async () => {
    const secondCredential: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-vercel", providerId: "vercel" };
    let resolveVerify: (() => void) | undefined;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [GH_CREDENTIAL, secondCredential], executionMode: "self-hosted-cli" }),
      verifyCredential: () =>
        new Promise((resolve) => {
          resolveVerify = () => resolve({ status: "valid", message: "ok", checkedAt: "2026-08-16T00:00:00.000Z" });
        }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    let verifyPromise!: Promise<void>;
    act(() => {
      verifyPromise = result.current.verify("github-pages");
    });

    await waitFor(() => expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.verifying).toBe(true));
    expect(result.current.rows!.find((r) => r.providerId === "vercel")!.verifying).toBe(false);

    await act(async () => {
      resolveVerify!();
      await verifyPromise;
    });
    expect(result.current.rows!.find((r) => r.providerId === "github-pages")!.verifying).toBe(false);
  });
});

describe("usePublishCredentials — save, error handling", () => {
  it("a rejected save surfaces a translated, per-row error and leaves that row's draft fields intact", async () => {
    const port = createFakePublishCredentialsPort({ createCredential: () => Promise.reject(new Error("network down")) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    const row = result.current.rows!.find((r) => r.providerId === "vercel")!;
    expect(row.error).toContain("Could not save this token");
    expect(row.error).toBe("Could not save this token (Unknown error).");
    expect(row.values.token ?? "").toBe("vc_abc"); // never discarded on failure — the operator should not have to retype it
    expect(row.saving).toBe(false);
  });

  it("a DUPLICATE_LABEL rejection (a write race — this row should already exist) surfaces its own reload-and-retry message", async () => {
    const port = createFakePublishCredentialsPort({ createCredential: () => Promise.reject(new ApiError({ message: "DUPLICATE_LABEL", status: 409 })) });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    const row = result.current.rows!.find((r) => r.providerId === "vercel")!;
    expect(row.error).toBe("This connection was already saved — reload the page and try again.");
  });

  it("a VALIDATION rejection surfaces the server's own detail through the save-error template", async () => {
    const port = createFakePublishCredentialsPort({
      createCredential: () => Promise.reject(new ApiError({ message: "VALIDATION", status: 400 }, { code: undefined, body: { detail: "owner is required" } })),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    const row = result.current.rows!.find((r) => r.providerId === "vercel")!;
    expect(row.error).toBe("Could not save this token (owner is required).");
  });

  it("an error on one provider's row never touches another provider's row", async () => {
    const port = createFakePublishCredentialsPort({
      createCredential: (input: { connection: { providerId: string } }) =>
        input.connection.providerId === "vercel" ? Promise.reject(new Error("nope")) : Promise.resolve(GH_CREDENTIAL),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_abc" }));
    act(() => result.current.setField({ providerId: "netlify", fieldName: "token", value: "nl_abc" }));
    await act(async () => {
      await result.current.save("vercel");
    });

    const byProvider = Object.fromEntries(result.current.rows!.map((row) => [row.providerId, row]));
    expect(byProvider["vercel"].error).not.toBeNull();
    expect(byProvider["netlify"].error).toBeNull();
    expect(byProvider["netlify"].values.token ?? "").toBe("nl_abc"); // untouched by the sibling row's failed save
  });
});

// c7-rev-settings-deploy 2026-09-24: `POST`/`PUT .../credentials` already verify the just-saved
// connection and return `verification` in the response (`publish-credentials.ts`, "did what I just
// typed work"), but the admin dropped it — a rejected token saved and showed "connected" with no
// warning, and a valid one never showed "connected as X" until a reload.
describe("usePublishCredentials — save surfaces the server's save-time verification", () => {
  function githubRow(rows: ReturnType<typeof usePublishCredentials>["rows"]) {
    return rows!.find((row) => row.providerId === "github-pages")!;
  }

  it("shows an invalid verdict returned with a new connection's create response", async () => {
    const port = createFakePublishCredentialsPort({
      createCredential: () =>
        Promise.resolve({
          ...GH_CREDENTIAL,
          verification: { status: "invalid", message: "GitHub rejected this token (401 Bad credentials).", checkedAt: "2026-09-24T00:00:00.000Z" },
        }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "ghp_bad" }));
    await act(async () => {
      await result.current.save("github-pages");
    });

    const row = githubRow(result.current.rows);
    expect(row.saved?.id).toBe("cred-1");
    expect(row.verification?.status).toBe("invalid");
    expect(row.verification?.message).toBe("GitHub rejected this token (401 Bad credentials).");
    expect(row.saved).not.toHaveProperty("verification");
  });

  it("heals accountLabel from a valid verdict returned with a replaced connection's update response", async () => {
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: [{ ...GH_CREDENTIAL, accountLabel: "old-account" }], executionMode: "self-hosted-cli" }),
      updateCredential: () =>
        Promise.resolve({
          ...GH_CREDENTIAL,
          accountLabel: null,
          verification: { status: "valid", message: "Connected as octocat.", checkedAt: "2026-09-24T00:00:00.000Z", accountLabel: "octocat" },
        }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "github-pages", fieldName: "token", value: "ghp_new" }));
    await act(async () => {
      await result.current.save("github-pages");
    });

    const row = githubRow(result.current.rows);
    expect(row.saved?.accountLabel).toBe("octocat");
    expect(row.verification?.message).toBe("Connected as octocat.");
  });

  it("a verdict for one saved token is not shown once the picker makes a different token the default", async () => {
    const backup: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, id: "cred-2", label: "backup", isDefault: false };
    let listCalls = 0;
    const port = createFakePublishCredentialsPort({
      listCredentials: () => {
        listCalls += 1;
        const credentials = listCalls === 1 ? [GH_CREDENTIAL, backup] : [{ ...GH_CREDENTIAL, isDefault: false }, { ...backup, isDefault: true }];
        return Promise.resolve({ credentials, executionMode: "self-hosted-cli" });
      },
      verifyCredential: () => Promise.resolve({ status: "valid", message: "Connected as octocat.", checkedAt: "2026-09-24T00:00:00.000Z" }),
      updateCredential: () => Promise.resolve({ ...backup, isDefault: true }),
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    await act(async () => {
      await result.current.verify("github-pages");
    });
    expect(githubRow(result.current.rows).verification?.message).toBe("Connected as octocat.");

    await act(async () => {
      await result.current.selectCredential({ providerId: "github-pages", credentialId: "cred-2" });
    });

    const row = githubRow(result.current.rows);
    expect(row.saved?.id).toBe("cred-2");
    expect(row.verification).toBeUndefined();
  });
});

describe("usePublishCredentials — rows come from the deploy registry's descriptors", () => {
  it("retains a draft entered before target descriptors load and waits for the credential contract before saving", async () => {
    const created = { ...GH_CREDENTIAL, id: "vercel-new", providerId: "vercel" };
    const createCredential = vi.fn().mockResolvedValue(created);
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result, rerender } = renderHook(({ targets }) => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets }), {
      wrapper, initialProps: { targets: undefined as typeof PUBLISH_TARGETS | undefined },
    });
    await waitFor(() => expect(result.current.executionMode).not.toBeUndefined());
    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "vc_draft" }));

    await act(async () => result.current.save("vercel"));

    expect(createCredential).not.toHaveBeenCalled();
    expect(result.current.rows).toBeUndefined();
    rerender({ targets: PUBLISH_TARGETS });
    expect(result.current.rows!.find(row => row.providerId === "vercel")!.values).toEqual({ token: "vc_draft" });
    await act(async () => result.current.save("vercel"));
    expect(createCredential).toHaveBeenCalledWith({ label: "default", connection: { providerId: "vercel", token: "vc_draft" } });
    expect(result.current.rows!.find(row => row.providerId === "vercel")!.saved).toEqual(created);
  });

  it("validates a secondary secret field while ordinary field edits preserve its error", async () => {
    const targets = [{ id: "bucket-host", label: "Bucket Host", configFields: [], credential: {
      tokenField: "secretKey", fields: [
        { name: "secretKey", label: "Secret key", required: true, secret: true as const },
        { name: "accessKey", label: "Access key", secret: true as const },
        { name: "bucket", label: "Bucket" },
      ],
    } }];
    const port = createFakePublishCredentialsPort();
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "bucket-host", fieldName: "accessKey", value: "   " }));

    expect(result.current.rows![0].error).toBe("Enter a token. Spaces alone are not a token.");
    act(() => result.current.setField({ providerId: "bucket-host", fieldName: "bucket", value: "site" }));
    expect(result.current.rows![0].error).toBe("Enter a token. Spaces alone are not a token.");
    expect(result.current.rows![0].values).toEqual({ accessKey: "   ", bucket: "site" });
    act(() => result.current.setField({ providerId: "bucket-host", fieldName: "accessKey", value: "valid_access_key" }));
    expect(result.current.rows![0].error).toBeNull();
    expect(result.current.rows![0].values.accessKey).toBe("valid_access_key");
  });

  it("stays undefined until the targets are known, even once credentials have loaded", async () => {
    const port = createFakePublishCredentialsPort();
    const { result, rerender } = renderHook(({ targets }) => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets }), {
      wrapper,
      initialProps: { targets: undefined as typeof PUBLISH_TARGETS | undefined },
    });
    await waitFor(() => expect(result.current.executionMode).not.toBeUndefined());
    expect(result.current.rows).toBeUndefined();

    rerender({ targets: PUBLISH_TARGETS });
    expect(result.current.rows?.map((row) => row.providerId)).toEqual(CREDENTIAL_TARGET_IDS);
  });

  it("lists only hosts that take a saved credential, carrying each host's label and credential form", async () => {
    const port = createFakePublishCredentialsPort();
    const targets = [PLAIN_TARGET, CLOUDFLARE_PAGES_TARGET];
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows![0]!.label).toBe("Cloudflare Pages");
    expect(result.current.rows![0]!.credential).toBe(CLOUDFLARE_PAGES_TARGET.credential);
  });

  it("saves a host whose token field has another name, sending exactly its declared fields", async () => {
    const createCredential = vi.fn().mockResolvedValue({ ...GH_CREDENTIAL, id: "cred-s3", providerId: "bucket-host" });
    const port = createFakePublishCredentialsPort({ createCredential });
    const bucket = {
      id: "bucket-host",
      label: "Bucket Host",
      configFields: [],
      credential: {
        tokenField: "secretKey",
        fields: [
          { name: "bucket", label: "Bucket", required: true },
          { name: "secretKey", label: "Secret key", required: true, secret: true as const },
          { name: "region", label: "Region" },
        ],
      },
    };
    const targets = [bucket];
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets }), { wrapper });
    await waitFor(() => expect(result.current.rows).not.toBeUndefined());

    act(() => result.current.setField({ providerId: "bucket-host", fieldName: "secretKey", value: "s3cr3t" }));
    await act(async () => result.current.save("bucket-host"));
    expect(createCredential).not.toHaveBeenCalled(); // bucket is required

    act(() => result.current.setField({ providerId: "bucket-host", fieldName: "bucket", value: " site " }));
    await act(async () => result.current.save("bucket-host"));
    expect(createCredential).toHaveBeenCalledWith({ label: "default", connection: { providerId: "bucket-host", bucket: "site", secretKey: "s3cr3t" } });
  });
});

describe("usePublishCredentials — save preflight characterization (L239)", () => {
  it.each([
    { name: "missing token on a new row", connected: false, values: {}, error: "Enter a token. Spaces alone are not a token.", writes: 0 },
    { name: "empty token on a new row", connected: false, values: { token: "" }, error: "Enter a token. Spaces alone are not a token.", writes: 0 },
    { name: "empty token on a connected row", connected: true, values: { token: "" }, error: null, writes: 0 },
    { name: "whitespace token on a connected row", connected: true, values: { token: "   " }, error: "Enter a token. Spaces alone are not a token.", writes: 0 },
    { name: "valid token with a missing required account", connected: false, values: { token: "fixture-token" }, error: null, writes: 0 },
    { name: "complete new connection", connected: false, values: { token: "fixture-token", accountId: "fixture-account" }, error: null, writes: 1 },
    { name: "complete replacement connection", connected: true, values: { token: "fixture-token", accountId: "fixture-account" }, error: null, writes: 1 },
  ])("preserves $name", async ({ connected, values, error, writes }) => {
    const saved: AdminPublishCredentialSummary = { ...GH_CREDENTIAL, providerId: "cloudflare-pages" };
    const createCredential = vi.fn(() => Promise.resolve(saved));
    const updateCredential = vi.fn(() => Promise.resolve(saved));
    const port = createFakePublishCredentialsPort({
      listCredentials: () => Promise.resolve({ credentials: connected ? [saved] : [], executionMode: "self-hosted-cli" }),
      createCredential,
      updateCredential,
    });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    act(() => {
      for (const [field, value] of Object.entries(values)) {
        result.current.setField({ providerId: "cloudflare-pages", fieldName: field, value: value ?? "" });
      }
    });
    await act(async () => result.current.save("cloudflare-pages"));
    expect(createCredential).toHaveBeenCalledTimes(connected ? 0 : writes);
    expect(updateCredential).toHaveBeenCalledTimes(connected ? writes : 0);
    const row = result.current.rows!.find(row => row.providerId === "cloudflare-pages")!;
    expect(row.error).toBe(error);
    expect(row.saving).toBe(false);
    expect(result.current.credentialChangePending).toBe(false);
    expect(row.values).toEqual(writes ? {} : values);
  });

  it("validates an edited draft before rejecting a duplicate in-flight save", async () => {
    let resolveCreate!: (saved: AdminPublishCredentialSummary) => void;
    const createCredential = vi.fn(() => new Promise<AdminPublishCredentialSummary>(resolve => { resolveCreate = resolve; }));
    const port = createFakePublishCredentialsPort({ createCredential });
    const { result } = renderHook(() => usePublishCredentials({ hooks, deps, port, t: fakeT, locale: fakeLocale, targets: PUBLISH_TARGETS }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "fixture-token" }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.save("vercel"); });
    act(() => result.current.setField({ providerId: "vercel", fieldName: "token", value: "" }));
    await act(async () => result.current.save("vercel"));
    const row = result.current.rows!.find(row => row.providerId === "vercel")!;
    expect(row.error).toBe("Enter a token. Spaces alone are not a token.");
    expect(row.saving).toBe(true);
    expect(createCredential).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCreate({ ...GH_CREDENTIAL, providerId: "vercel" });
      await pending;
    });
    expect(result.current.rows!.find(row => row.providerId === "vercel")!.values).toEqual({ token: "" });
  });
});
