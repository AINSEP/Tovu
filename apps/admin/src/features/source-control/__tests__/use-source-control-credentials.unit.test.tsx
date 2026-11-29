import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useSourceControlCredentials, useWiredSourceControlCredentials } from "@/features/source-control/hooks/source-control-credentials-dependencies.hooks";
import { createFakeSourceControlCredentialsPort } from "../hooks/source-control-credentials-dependencies.hooks";
import type { AdminSourceControlCredentialSummary } from "@jini-ai/admin/source-control/api/source-control-api.types";
import { ApiError } from "@/lib/admin-http/request";
import { SOURCE_CONTROL_PROVIDERS_SNAPSHOT } from "./source-control-providers.fixture";

/** The fake port with the fixture hosts listed (GitHub, and Forge with a required username). */
function fakePort(overrides: Parameters<typeof createFakeSourceControlCredentialsPort>[0] = {}) {
  return createFakeSourceControlCredentialsPort({ listProviders: () => Promise.resolve(SOURCE_CONTROL_PROVIDERS_SNAPSHOT), ...overrides });
}

/**
 * @file `useSourceControlCredentials`, exercised against `createFakeSourceControlCredentialsPort` —
 * no `fetch` stubbing needed, same "the pure hook is independently testable against its fake port"
 * precedent `use-timeline-section.unit.test.tsx`'s own header documents for its own injected-port
 * describe block.
 */

function wrapper({ children }: { children: ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const T = (key: string): string => key;

function githubCredential(overrides: Partial<AdminSourceControlCredentialSummary> = {}): AdminSourceControlCredentialSummary {
  return {
    id: "cred-github-1",
    providerId: "github",
    label: "default",
    configured: true,
    isDefault: true,
    createdAt: "2026-08-15T09:00:00.000Z",
    updatedAt: "2026-08-15T09:00:00.000Z",
    ...overrides,
  };
}

describe("useSourceControlCredentials", () => {
  it("creates and rotates a provider with a non-default token name through canonical wire input", async () => {
    const saved = githubCredential({ id: "example-access-1", providerId: "example-access" });
    const rotated = { ...saved, updatedAt: "2026-10-22T12:00:00.000Z" };
    const createCredential = vi.fn().mockResolvedValue(saved);
    const updateCredential = vi.fn().mockResolvedValue(rotated);
    const port = fakePort({
      listCredentials: async () => ({ credentials: [] }), createCredential, updateCredential,
      listProviders: async () => ({ providers: [{ id: "example-access", label: "Example Access", credential: {
        tokenField: "accessToken", fields: [
          { name: "accessToken", label: "Access token", required: true, secret: true },
          { name: "username", label: "Username", required: true },
        ],
      } }], switchedOff: [], refusals: [] }),
    });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    act(() => { result.current.setToken({ providerId: "example-access", value: "first-secret" }); result.current.setField({ providerId: "example-access", name: "username", value: "operator" }); });
    await act(() => result.current.save("example-access"));
    expect(createCredential).toHaveBeenCalledWith({ label: "default", connection: { providerId: "example-access", token: "first-secret", username: "operator" } });
    act(() => { result.current.setToken({ providerId: "example-access", value: "replacement-secret" }); result.current.setField({ providerId: "example-access", name: "username", value: "new-operator" }); });
    await act(() => result.current.save("example-access"));
    expect(updateCredential).toHaveBeenCalledWith({ id: saved.id, input: { connection: { providerId: "example-access", token: "replacement-secret", username: "new-operator" } } });
    expect(result.current.rows![0]!.saved).toEqual(rotated);
    expect(result.current.rows![0]!.token).toBe("");
  });

  it("does not overwrite a confirmed replacement when the initial-read query refreshes later", async () => {
    let listed = githubCredential();
    const updated = githubCredential({ updatedAt: "2026-10-17T12:00:00.000Z" });
    const port = fakePort({ listCredentials: async () => ({ credentials: [listed] }), updateCredential: async () => updated });
    const { result } = renderHook(() => {
      const controller = useSourceControlCredentials({ port: port, t: T, locale: "en" });
      const query = useFetchQuery({ key: ["source-control", "credentials"], fetch: () => port.listCredentials() });
      return { controller, query, invalidate: useInvalidate() };
    }, { wrapper });
    await waitFor(() => expect(result.current.controller.rows).toBeDefined());
    act(() => result.current.controller.setToken({ providerId: "github", value: "replacement" }));
    await act(() => result.current.controller.save("github"));
    expect(result.current.controller.rows!.find(row => row.providerId === "github")!.saved).toEqual(updated);
    listed = githubCredential({ label: "Stale background copy" });
    act(() => result.current.invalidate({ key: ["source-control", "credentials"] }));
    await waitFor(() => expect(result.current.query.data?.credentials).toEqual([listed]));
    expect(result.current.controller.rows!.find(row => row.providerId === "github")!.saved).toEqual(updated);
  });

  it("does not save a provider absent from both the catalog and saved connections", async () => {
    const createCredential = vi.fn();
    const updateCredential = vi.fn();
    const port = fakePort({ createCredential, updateCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    act(() => result.current.setToken({ providerId: "missing", value: "valid-token" }));
    await act(() => result.current.save("missing"));
    expect(result.current.rows!.map(row => row.providerId)).toEqual(["github", "forge"]);
    expect(createCredential).not.toHaveBeenCalled();
    expect(updateCredential).not.toHaveBeenCalled();
  });

  it("replacing the default leaves another provider's saved credential intact", async () => {
    const other = githubCredential({ id: "forge-1", providerId: "forge" });
    const updated = githubCredential({ updatedAt: "2026-10-17T12:00:00.000Z" });
    const port = fakePort({
      listCredentials: async () => ({ credentials: [githubCredential(), other] }),
      updateCredential: async () => updated,
    });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    act(() => result.current.setToken({ providerId: "github", value: "replacement" }));
    await act(() => result.current.save("github"));
    expect(result.current.rows!.find(row => row.providerId === "github")!.saved).toEqual(updated);
    expect(result.current.rows!.find(row => row.providerId === "forge")!.saved).toEqual(other);
  });

  it("can save a listed provider while the initial credential list is still pending", async () => {
    let resolveList!: (value: { credentials: AdminSourceControlCredentialSummary[] }) => void;
    const initial = new Promise<{ credentials: AdminSourceControlCredentialSummary[] }>(resolve => { resolveList = resolve; });
    const saved = githubCredential();
    const createCredential = vi.fn(async () => saved);
    const port = fakePort({
      listCredentials: () => initial,
      createCredential,
    });
    const { result } = renderHook(() => {
      const controller = useSourceControlCredentials({ port: port, t: T, locale: "en" });
      const catalog = useFetchQuery({ key: ["source-control", "providers"], fetch: () => port.listProviders() });
      return { controller, catalog: catalog.data };
    }, { wrapper });
    await waitFor(() => expect(result.current.catalog).toEqual(SOURCE_CONTROL_PROVIDERS_SNAPSHOT));
    act(() => result.current.controller.setToken({ providerId: "github", value: "new-token" }));
    await act(() => result.current.controller.save("github"));
    expect(createCredential).toHaveBeenCalledWith({ label: "default", connection: { providerId: "github", token: "new-token" } });
    await waitFor(() => expect(result.current.controller.rows?.find(row => row.providerId === "github")?.saved).toEqual(saved));
    expect(result.current.controller.rows!.find(row => row.providerId === "github")!.token).toBe("");
    await act(async () => { resolveList({ credentials: [saved] }); });
    expect(result.current.controller.rows!.find(row => row.providerId === "github")!.saved).toEqual(saved);
  });

  it("wires the real credential and provider clients and binds the resolved locale", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://tovu.test");
      let body: unknown;
      if (url.pathname === "/api/admin/v1/workspaces/workspace-local/system/source-control/credentials") body = { credentials: [githubCredential()] };
      else if (url.pathname === "/api/admin/v1/workspaces/workspace-local/system/source-control/providers") body = SOURCE_CONTROL_PROVIDERS_SNAPSHOT;
      else if (url.pathname === "/api/admin/v1/workspaces/workspace-local/settings/effective" && url.searchParams.get("namespace") === "core.language") body = { data: [{ key: "locale", value: "es" }] };
      else throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetch);
    const view = renderHook(() => useWiredSourceControlCredentials(), { wrapper });
    try {
      await waitFor(() => expect(view.result.current.rows?.find(row => row.providerId === "github")?.saved).toEqual(githubCredential()));
      await waitFor(() => expect(view.result.current.t("Source Control")).toBe("Control de código fuente"));
      expect(view.result.current.loadError).toBeNull();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("starts with rows undefined, then resolves one row per listed host once both lists load", async () => {
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }) });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });

    expect(result.current.rows).toBeUndefined();

    await waitFor(() => expect(result.current.rows).toBeDefined());
    expect(result.current.rows!.map((row) => row.providerId)).toEqual(["github", "forge"]);
    expect(result.current.rows!.every((row) => row.saved === undefined)).toBe(true);
  });

  it("marks a provider's row saved once its default credential is present in the initial load", async () => {
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [githubCredential()] }) });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });

    await waitFor(() => expect(result.current.rows).toBeDefined());
    const githubRow = result.current.rows!.find((row) => row.providerId === "github");
    expect(githubRow?.saved?.id).toBe("cred-github-1");
    const forgeRow = result.current.rows!.find((row) => row.providerId === "forge");
    expect(forgeRow?.saved).toBeUndefined();
  });

  it("sets a load error when listCredentials rejects, without throwing", async () => {
    const port = fakePort({ listCredentials: () => Promise.reject(new Error("network down")) });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });

    await waitFor(() => expect(result.current.loadError).not.toBeNull());
    expect(result.current.loadError).toBe("Could not load source control connections (unknown error).");
  });

  it("setToken/setField update only the targeted row's own draft state", async () => {
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }) });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    act(() => result.current.setToken({ providerId: "github", value: "ghp_abc" }));
    act(() => result.current.setField({ providerId: "forge", name: "username", value: "alice" }));

    const github = result.current.rows!.find((row) => row.providerId === "github")!;
    const forge = result.current.rows!.find((row) => row.providerId === "forge")!;
    expect(github.token).toBe("ghp_abc");
    expect(github.readyToSave).toBe(true);
    expect(forge.values).toEqual({ username: "alice" });
    expect(forge.token).toBe("");
    expect(forge.readyToSave).toBe(false);
  });

  it("save() is a no-op (no create call) when the row isn't ready — e.g. a blank token", async () => {
    const createCredential = vi.fn();
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }), createCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    await act(() => result.current.save("github"));
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("save() CREATEs with the fixed row label when this provider has nothing saved yet, then clears the draft", async () => {
    const createCredential = vi.fn().mockResolvedValue(githubCredential());
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }), createCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    act(() => result.current.setToken({ providerId: "github", value: "ghp_abc" }));
    await act(() => result.current.save("github"));

    expect(createCredential).toHaveBeenCalledWith({ label: "default", connection: { providerId: "github", token: "ghp_abc" } });
    const githubRow = result.current.rows!.find((row) => row.providerId === "github")!;
    expect(githubRow.saved?.id).toBe("cred-github-1");
    expect(githubRow.token).toBe(""); // draft cleared after a successful save
  });

  it("save() UPDATEs the existing default's id when this provider already has a saved connection", async () => {
    const updated = githubCredential({ updatedAt: "2026-10-03T09:00:00.000Z" });
    const updateCredential = vi.fn().mockResolvedValue(updated);
    const port = fakePort({
      listCredentials: () => Promise.resolve({ credentials: [githubCredential()] }),
      updateCredential,
    });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    act(() => result.current.setToken({ providerId: "github", value: "ghp_new" }));
    await act(() => result.current.save("github"));

    expect(updateCredential).toHaveBeenCalledWith({ id: "cred-github-1", input: { connection: { providerId: "github", token: "ghp_new" } } });
    const githubRow = result.current.rows!.find((row) => row.providerId === "github")!;
    expect(githubRow.saved).toEqual(updated);
    expect(githubRow.token).toBe("");
    expect(githubRow.saving).toBe(false);
  });

  it("save() requires the token AND every required declared field before it will call createCredential", async () => {
    const createCredential = vi.fn().mockResolvedValue(githubCredential({ providerId: "forge" }));
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }), createCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    act(() => result.current.setToken({ providerId: "forge", value: "app-pw" }));
    await act(() => result.current.save("forge"));
    expect(createCredential).not.toHaveBeenCalled();

    act(() => result.current.setField({ providerId: "forge", name: "username", value: "alice" }));
    await act(() => result.current.save("forge"));
    expect(createCredential).toHaveBeenCalledWith({
      label: "default",
      connection: { providerId: "forge", token: "app-pw", username: "alice" },
    });
  });

  it.each([
    [new Error("server exploded"), "Could not save this connection (unknown error)."],
    [new ApiError({ message: "duplicate", status: 409 }, { code: "DUPLICATE_LABEL" }), "This connection was already saved — reload the page and try again."],
    [new ApiError({ message: "bad request", status: 400 }, { code: "VALIDATION", body: { detail: "token is required" } }), "Could not save this connection (token is required)."],
    [new ApiError({ message: "server exploded", status: 500 }), "Could not save this connection (server exploded)."],
  ])("save() surfaces %s as the row error and clears saving", async (failure, expected) => {
    const createCredential = vi.fn().mockRejectedValue(failure);
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [] }), createCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    act(() => result.current.setToken({ providerId: "github", value: "ghp_abc" }));
    await act(() => result.current.save("github"));

    const githubRow = result.current.rows!.find((row) => row.providerId === "github")!;
    expect(githubRow.saving).toBe(false);
    expect(githubRow.error).toBe(expected);
    expect(githubRow.saved).toBeUndefined();
    expect(githubRow.token).toBe("ghp_abc"); // draft is NOT cleared on a failed save
  });

  it("keeps a saved connection whose host is not listed as a row marked unlisted, and never saves to it (IRON RULE)", async () => {
    const createCredential = vi.fn();
    const port = fakePort({ listCredentials: () => Promise.resolve({ credentials: [githubCredential({ id: "gl-1", providerId: "gitlab" })] }), createCredential });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());

    const gitlab = result.current.rows!.find((row) => row.providerId === "gitlab")!;
    expect(gitlab.info.listed).toBe(false);
    expect(gitlab.saved?.id).toBe("gl-1");
    act(() => result.current.setToken({ providerId: "gitlab", value: "glpat" }));
    await act(() => result.current.save("gitlab"));
    expect(createCredential).not.toHaveBeenCalled();
  });

  it("still shows saved connections when the host list fails to load", async () => {
    const port = createFakeSourceControlCredentialsPort({
      listProviders: () => Promise.reject(new Error("down")),
      listCredentials: () => Promise.resolve({ credentials: [githubCredential()] }),
    });
    const { result } = renderHook(() => useSourceControlCredentials({ port: port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    expect(result.current.rows!.map((row) => [row.providerId, row.info.listed])).toEqual([["github", false]]);
  });
});
