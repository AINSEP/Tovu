import { buildCredentialConnectionInput, requiredFieldsFilled, withPromotedDefault, PUBLISH_CREDENTIAL_ROW_LABEL } from "@jini-ai/devops/deploy/react/rules";
import { buildSourceControlConnectionInput, sourceControlProviderInfoFromDescriptor, SOURCE_CONTROL_CREDENTIAL_ROW_LABEL } from "@jini-ai/devops/source-control/react/rules";
import { translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { credentialDraftError } from "@/lib/credential-copy";
import { suggestCredentialWorksFor } from "@jini-ai/platform/secrets/credential-sets/contracts";
import { localizePublishTargets, localizeSourceControlProviders } from "@jini-ai/admin/shell/lib/descriptor-i18n";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { accessTokenExistingRowReadyToSave, accessTokenRowReadyToSave, buildAccessTokenConnectionInput, buildAccessTokenUpdatePatch, classifyAccessTokenSubmitError } from "@jini-ai/integrations/react/credentials/access-token-forms";
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import type { AdminCustomCredentialSummary, AdminPublishCredentialSummary } from "@jini-ai/admin/security/api/security-api.types";
import type { AdminSourceControlCredentialSummary } from "@jini-ai/admin/source-control/api/source-control-api.types";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { useAccessTokens } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import { useWiredAccessTokens } from "../use-access-tokens.hooks";
import { createFakeAccessTokensPort } from "../access-tokens-dependencies.hooks";
import { ACCESS_TOKENS_RESOURCE, ACCESS_TOKEN_CATEGORIES } from "../../rules";
import { ACCESS_TOKEN_PROVIDER_COPY } from "../../access-token-copy";
import type { AccessTokenExistingRowState, AccessTokenProviderGroupState } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import type { AccessTokenRow } from "@jini-ai/admin/security/access-token-rows";
import { PUBLISH_TARGETS } from "../../../deployment/__tests__/publish-targets.fixture";
import { SOURCE_CONTROL_TEST_DESCRIPTORS } from "../../__tests__/access-token-providers.fixture";

const HOOKS = { useFetchQuery, useSettlementGeneration, useContentRefreshSubscription };
const DEPS: Parameters<typeof useAccessTokens>[0]["deps"] = {
  ACCESS_TOKENS_RESOURCE, ACCESS_TOKEN_CATEGORIES, ACCESS_TOKEN_PROVIDER_COPY,
  LEGACY_SENTINEL_LABELS: { publish: PUBLISH_CREDENTIAL_ROW_LABEL, "source-control": SOURCE_CONTROL_CREDENTIAL_ROW_LABEL },
  localizePublishTargets, localizeSourceControlProviders, credentialDraftError, describeApiError,
  isApiError: (error): error is ApiError => error instanceof ApiError,
  translateCredentialMessage, requiredFieldsFilled, suggestCredentialWorksFor, sourceControlProviderInfoFromDescriptor,
  buildCredentialConnectionInput, buildSourceControlConnectionInput, accessTokenRowReadyToSave,
  accessTokenExistingRowReadyToSave, buildAccessTokenConnectionInput, buildAccessTokenUpdatePatch,
  classifyAccessTokenSubmitError, withPromotedDefault,
};

/** The fake port with the fixture deploy registry and source-control hosts loaded — the admin names
 *  no host of its own. */
function fakePort(overrides: Parameters<typeof createFakeAccessTokensPort>[0] = {}) {
  return createFakeAccessTokensPort({
    publishTargets: { list: () => Promise.resolve(PUBLISH_TARGETS) },
    sourceControlProviders: { list: () => Promise.resolve(SOURCE_CONTROL_TEST_DESCRIPTORS) },
    ...overrides,
  });
}

/**
 * @file (2026-09-04 coverage pass) `use-access-tokens.hooks.ts` was at 58% line / 51% branch
 * coverage — the entire non-custom `replaceToken` body, `createToken`, `openAddForm`/`closeAddForm`/
 * `setAddField`, `createCustomCredential`, `mergeCredential`/`refetchStore` (the PUBLISH and
 * SOURCE-CONTROL merge branches specifically — every prior test here only ever exercised `custom`
 * rows for create/replace, and only ever REJECTED publish/source-control writes, so the success
 * paths for those two stores were never reached), the three-way `accessTokensLoadError` priority
 * (only the background-reload-rejection path was covered, never an actual INITIAL load failure),
 * and `accessTokenSubmitErrorMessage`'s duplicate-label/validation/generic classification were all
 * at zero. The blocks below fill each of those in, plus `useWiredAccessTokens` (the real-port/
 * real-locale binding), which had never been called at all.
 */

/**
 * @file Regression coverage for two Terra audit findings (2026-08-19, Codex sol bug/architecture
 * audit) in `useAccessTokens`, plus a 2026-09-01 owner-reported bug:
 *
 * - HIGH #2: editing a saved token's Token/Account/Username field BEFORE its Name field erased the
 *   displayed Name, because the first partial draft update was seeded from `blankDraft()` (whose
 *   `name` is `""`) instead of the persisted row.
 * - MEDIUM: `removeToken`/`makeDefault` awaited their API calls with no error handling at all, so a
 *   rejected call (network/auth/server failure) produced an unhandled rejection and no visible
 *   change — the user could not tell the operation had failed.
 * - Owner-reported: a custom credential's saved `username` (e.g. a fly.io login) rendered BLANK in
 *   the edit form even though it was genuinely saved server-side, forcing a retype on every visit to
 *   this page. Root cause: `AccessTokenRow` carried no `username` field at all until `rules.ts` grew
 *   one (2026-09-01) — every draft fallback in this file seeded `username: ""` unconditionally, with
 *   no saved value to seed FROM even once the row started carrying one.
 */

function wrapper({ children }: { children: ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const T = (key: string): string => key;

function publishCredential(overrides: Partial<AdminPublishCredentialSummary> = {}): AdminPublishCredentialSummary {
  return {
    credentialType: "vendor",
    worksFor: [],
    id: "cred-1",
    providerId: "github-pages",
    label: "Production",
    configured: true,
    isDefault: true,
    accountLabel: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function customCredential(overrides: Partial<AdminCustomCredentialSummary> = {}): AdminCustomCredentialSummary {
  return {
    credentialType: "custom",
    worksFor: [],
    id: "custom-1",
    label: "example-host.io deploy",
    category: "hosting",
    baseUrl: "https://api.example-host.io",
    additionalHosts: [],
    configured: true,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function sourceControlCredential(overrides: Partial<AdminSourceControlCredentialSummary> = {}): AdminSourceControlCredentialSummary {
  return {
    id: "sc-1",
    providerId: "gitlab",
    label: "Main",
    configured: true,
    isDefault: true,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Locates one saved row's controller state across every provider group — `groups` is a flat list
 *  of per-provider buckets, not keyed by row id, so every assertion below has to search it. */
function findRow(groups: readonly AccessTokenProviderGroupState[] | undefined, id: string): AccessTokenExistingRowState | undefined {
  for (const group of groups ?? []) {
    const found = group.rows.find((r) => r.row.id === id);
    if (found) return found;
  }
  return undefined;
}

/** Locates one provider's own group by `(kind, providerId)` — the `addForm`-level tests below need
 *  this rather than {@link findRow}, since an unconnected provider's `addForm` state exists even
 *  when its `rows` array is empty. */
function findGroup(groups: readonly AccessTokenProviderGroupState[] | undefined, kind: string, providerId: string): AccessTokenProviderGroupState | undefined {
  return (groups ?? []).find((g) => g.info.kind === kind && g.info.providerId === providerId);
}

describe("custom project-key attachments", () => {
  it.each([
    { available: true, selected: undefined, expected: "project" },
    { available: true, selected: "site" as const, expected: "project" },
    { available: false, selected: "project" as const, expected: "site" },
  ])("creates a $expected key when project storage is $available and selection is $selected", async ({ available, selected, expected }) => {
    const create = vi.fn(async () => customCredential());
    const port = fakePort({ custom: { list: async () => ({ credentials: [], projectKeysAvailable: available }), create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const token = ["synthetic", expected, "value"].join("-");
    act(() => result.current.setCustomAddField({ name: "Fresh key", baseUrl: "https://api.example.test", token, scope: selected }));
    await act(() => result.current.createCustomCredential());
    expect(create).toHaveBeenCalledWith({ scope: expected, label: "Fresh key", worksFor: [], category: "general",
      baseUrl: "https://api.example.test", additionalHosts: undefined, connection: { token } });
    expect(result.current.projectKeysAvailable).toBe(available);
  });

  it("refreshes usage after attaching and detaching, retaining the key and other sites; duplicate clicks write once", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let attached = false;
    const useKey = vi.fn(async ({ use }: { keyId: string; use: boolean }) => { await pending; attached = use; });
    const list = vi.fn(async () => ({ projectKeysAvailable: true, credentials: [customCredential({
      scope: "project", usedByThisSite: attached, usedBy: attached ? ["Docs", "Shop"] : ["Docs"],
    })] }));
    const port = fakePort({ custom: { list, useKey } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const saved = findRow(result.current.groups, "custom-1")!.row;
    let first!: Promise<void>;
    act(() => { first = result.current.setCustomKeyUse({ row: saved, use: true }); });
    await act(() => result.current.setCustomKeyUse({ row: saved, use: true }));
    expect(result.current.customKeyBusy[saved.id]).toEqual({ saving: true, error: null });
    expect(useKey).toHaveBeenCalledTimes(1);
    expect(useKey).toHaveBeenLastCalledWith({ keyId: saved.id, use: true });
    await act(async () => { release(); await first; });
    expect(findRow(result.current.groups, saved.id)!.row).toMatchObject({ usedByThisSite: true, usedBy: ["Docs", "Shop"] });
    await act(() => result.current.setCustomKeyUse({ row: findRow(result.current.groups, saved.id)!.row, use: false }));
    expect(useKey).toHaveBeenLastCalledWith({ keyId: saved.id, use: false });
    expect(findRow(result.current.groups, saved.id)!.row).toMatchObject({ usedByThisSite: false, usedBy: ["Docs"] });
    expect(result.current.customKeyBusy[saved.id]).toEqual({ saving: false, error: null });
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("keeps the usage facts on a failed write and permits a retry", async () => {
    const useKey = vi.fn(async () => { throw new Error("Could not change site usage."); });
    const saved = customCredential({ scope: "project", usedByThisSite: false, usedBy: ["Docs"] });
    const port = fakePort({ custom: { list: async () => ({ credentials: [saved], projectKeysAvailable: true }), useKey } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, saved.id)!.row;
    await act(() => result.current.setCustomKeyUse({ row: target, use: true }));
    expect(result.current.customKeyBusy[saved.id]).toEqual({ saving: false, error: "unknown error" });
    expect(findRow(result.current.groups, saved.id)!.row).toMatchObject({ usedByThisSite: false, usedBy: ["Docs"] });
    await act(() => result.current.setCustomKeyUse({ row: target, use: true }));
    expect(useKey).toHaveBeenCalledTimes(2);
    await act(() => result.current.setCustomKeyUse({ row: { ...target, scope: "site" }, use: true }));
    expect(useKey).toHaveBeenCalledTimes(2);
  });

  it("reports a failed metadata refresh after the attachment was saved", async () => {
    const saved = customCredential({ scope: "project", usedByThisSite: false, usedBy: [] });
    const port = fakePort({ custom: { list: async () => ({ credentials: [saved], projectKeysAvailable: true }), useKey: async () => ({}) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    port.custom.list = async () => { throw new Error("Usage refresh failed."); };
    await act(() => result.current.setCustomKeyUse({ row: findRow(result.current.groups, saved.id)!.row, use: true }));
    expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error");
    expect(result.current.customKeyBusy[saved.id].saving).toBe(false);
  });

  it("retains attachment facts when a metadata-only update omits them", async () => {
    const saved = customCredential({ scope: "project", usedByThisSite: true, usedBy: ["Docs", "Shop"] });
    const port = fakePort({ custom: { list: async () => ({ credentials: [saved], projectKeysAvailable: true }),
      update: async () => customCredential({ scope: "project", label: "Renamed key" }),
    } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, saved.id)!.row;
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { name: "Renamed key" } }));
    await act(() => result.current.replaceToken(target));
    expect(findRow(result.current.groups, saved.id)!.row).toMatchObject({ name: "Renamed key", scope: "project", usedByThisSite: true, usedBy: ["Docs", "Shop"] });
  });
});

describe("Works for metadata", () => {
  it.each(["publish", "custom"] as const)("sends the explicit selection when creating a %s credential", async kind => {
    const saved = kind === "publish" ? publishCredential({ worksFor: ["github", "netlify"] }) : customCredential({ worksFor: ["github", "netlify"] });
    const create = vi.fn().mockResolvedValue(saved);
    const port = fakePort({ publish: { create }, custom: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    if (kind === "publish") {
      const ref = { kind: "publish" as const, providerId: "netlify" };
      act(() => result.current.setAddField(ref, { name: "Production access", token: "test-token", worksFor: ["github", "netlify"] }));
      await act(() => result.current.createToken(ref));
    } else {
      act(() => result.current.setCustomAddField({ name: "Production access", token: "test-token", baseUrl: "https://api.example.com", worksFor: ["github", "netlify"] }));
      await act(() => result.current.createCustomCredential());
    }
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ label: "Production access", worksFor: ["github", "netlify"] }));
  });

  it.each([
    ["publish", "GITHUB", "github"], ["publish", "NETLIFY", "netlify"],
    ["custom", "GITHUB", "github"], ["custom", "NETLIFY", "netlify"],
  ] as const)("prefills the %s label %s and respects an explicit clear", async (kind, label, id) => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };
    if (kind === "publish") {
      act(() => result.current.setAddField(ref, { name: label }));
      expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.worksFor).toEqual([id]);
      act(() => result.current.setAddField(ref, { worksFor: [] }));
      act(() => result.current.setAddField(ref, { token: "test-token" }));
      act(() => result.current.setAddField(ref, { name: "VERCEL" }));
      expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.worksFor).toEqual([]);
    } else {
      act(() => result.current.setCustomAddField({ name: label }));
      expect(result.current.customAddForm.worksFor).toEqual([id]);
      act(() => result.current.setCustomAddField({ worksFor: [] }));
      act(() => result.current.setCustomAddField({ baseUrl: "https://api.example.com" }));
      act(() => result.current.setCustomAddField({ name: "VERCEL" }));
      expect(result.current.customAddForm.worksFor).toEqual([]);
    }
  });

  it.each(["github production", " GitHub", "unknown-provider"])("does not prefill the non-exact label %s", async name => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    act(() => result.current.setCustomAddField({ name }));
    expect(result.current.customAddForm.worksFor).toEqual([]);
  });

  it.each(["publish", "custom"] as const)("edits and clears %s compatibility without re-entering a token", async kind => {
    const saved = kind === "publish" ? publishCredential({ worksFor: ["plugin-off"] }) : customCredential({ worksFor: ["plugin-off"] });
    const update = vi.fn().mockImplementation(async ({ input: patch }: { input: object }) => ({ ...saved, ...patch }));
    const port = fakePort({
      publish: { list: async () => ({ credentials: kind === "publish" ? [saved as AdminPublishCredentialSummary] : [], executionMode: "self-hosted-cli" }), update },
      custom: { list: async () => ({ credentials: kind === "custom" ? [saved as AdminCustomCredentialSummary] : [] }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(findRow(result.current.groups, saved.id)).toBeDefined());
    expect(result.current.worksForOptions).toEqual(expect.arrayContaining([
      { value: "github-pages", label: "GitHub Pages" }, { value: "github", label: "GitHub" },
    ]));
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { worksFor: ["plugin-off", "github"] } }));
    expect(findRow(result.current.groups, saved.id)?.readyToSave).toBe(true);
    await act(() => result.current.replaceToken(findRow(result.current.groups, saved.id)!.row));
    expect(update).toHaveBeenLastCalledWith({ id: saved.id, input: { worksFor: ["plugin-off", "github"] } });
    expect(findRow(result.current.groups, saved.id)?.worksFor).toEqual(["plugin-off", "github"]);
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { worksFor: [] } }));
    await act(() => result.current.replaceToken(findRow(result.current.groups, saved.id)!.row));
    expect(update).toHaveBeenLastCalledWith({ id: saved.id, input: { worksFor: [] } });
    expect(findRow(result.current.groups, saved.id)?.readyToSave).toBe(false);
  });

  it.each(["publish", "custom"] as const)("preserves unknown %s ids during an unrelated rename", async kind => {
    const saved = kind === "publish" ? publishCredential({ worksFor: ["plugin-off"] }) : customCredential({ worksFor: ["plugin-off"] });
    const update = vi.fn().mockImplementation(async ({ input: patch }: { input: object }) => ({ ...saved, ...patch }));
    const port = fakePort({
      publish: { list: async () => ({ credentials: kind === "publish" ? [saved as AdminPublishCredentialSummary] : [], executionMode: "self-hosted-cli" }), update },
      custom: { list: async () => ({ credentials: kind === "custom" ? [saved as AdminCustomCredentialSummary] : [] }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(findRow(result.current.groups, saved.id)).toBeDefined());
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { name: "Renamed" } }));
    await act(() => result.current.replaceToken(findRow(result.current.groups, saved.id)!.row));
    expect(update).toHaveBeenCalledWith({ id: saved.id, input: { label: "Renamed" } });
    expect(findRow(result.current.groups, saved.id)?.worksFor).toEqual(["plugin-off"]);
  });
});

describe("useAccessTokens: setExistingField", () => {
  it("retains all three confirmed store inventories when their seed queries refresh later", async () => {
    let publish = publishCredential();
    let sourceControl = sourceControlCredential();
    let custom = customCredential();
    const port = fakePort({
      publish: { list: async () => ({ credentials: [publish], executionMode: "self-hosted-cli" }) },
      sourceControl: { list: async () => ({ credentials: [sourceControl] }) },
      custom: { list: async () => ({ credentials: [custom] }) },
    });
    const { result } = renderHook(() => {
      const controller = useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" });
      const publishQuery = useFetchQuery({ key: ["security", "publish-credentials"], fetch: () => port.publish.list() });
      const sourceControlQuery = useFetchQuery({ key: ["security", "source-control-credentials"], fetch: () => port.sourceControl.list() });
      const customQuery = useFetchQuery({ key: ["security", "custom-credentials"], fetch: () => port.custom.list() });
      return { controller, publishQuery, sourceControlQuery, customQuery, invalidate: useInvalidate() };
    }, { wrapper });
    await waitFor(() => expect(result.current.controller.totalCount).toBe(3));
    publish = publishCredential({ label: "New publish read" });
    sourceControl = sourceControlCredential({ label: "New source-control read" });
    custom = customCredential({ label: "New custom read" });
    act(() => result.current.invalidate({ key: ["security"] }));
    await waitFor(() => {
      expect(result.current.publishQuery.data?.credentials).toEqual([publish]);
      expect(result.current.sourceControlQuery.data?.credentials).toEqual([sourceControl]);
      expect(result.current.customQuery.data?.credentials).toEqual([custom]);
    });
    expect(findRow(result.current.controller.groups, "cred-1")?.name).toBe("Production");
    expect(findRow(result.current.controller.groups, "sc-1")?.name).toBe("Main");
    expect(findRow(result.current.controller.groups, "custom-1")?.name).toBe("example-host.io deploy");
  });

  it.each(["publish", "custom"] as const)("sends nothing for a %s replacement that was never edited, keeping the saved row's prefill", async (kind) => {
    const update = vi.fn();
    const saved = kind === "publish" ? publishCredential() : customCredential();
    const port = fakePort({
      publish: { list: async () => ({ credentials: kind === "publish" ? [publishCredential()] : [], executionMode: "self-hosted-cli" }), update },
      custom: { list: async () => ({ credentials: kind === "custom" ? [customCredential()] : [] }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(findRow(result.current.groups, saved.id)).toBeDefined());
    // A row as an older read might hand it over: no saved username, no Works-for list.
    const row = { ...findRow(result.current.groups, saved.id)!.row, username: undefined, worksFor: undefined };
    await act(() => result.current.replaceToken(row));
    expect(update).not.toHaveBeenCalled();
    expect(findRow(result.current.groups, saved.id)).toMatchObject({ token: "", name: saved.label, username: "", worksFor: [], saving: false, error: null });
  });

  it.each(["publish", "custom"] as const)("rejects an invalid %s replacement and clears the error when its draft is corrected", async (kind) => {
    const update = vi.fn();
    const saved = kind === "publish" ? publishCredential() : customCredential();
    const port = fakePort({
      publish: { list: async () => ({ credentials: kind === "publish" ? [publishCredential()] : [], executionMode: "self-hosted-cli" }), update },
      custom: { list: async () => ({ credentials: kind === "custom" ? [customCredential()] : [] }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(findRow(result.current.groups, saved.id)).toBeDefined());
    const row = findRow(result.current.groups, saved.id)!.row;
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { token: "bad token" } }));
    await act(() => result.current.replaceToken(row));
    expect(findRow(result.current.groups, saved.id)).toMatchObject({
      token: "bad token", name: saved.label, saving: false,
      error: "Hosted tokens must use visible ASCII characters (0x21–0x7E).",
      row,
    });
    expect(update).not.toHaveBeenCalled();
    act(() => result.current.setExistingField({ rowId: saved.id, patch: { token: "corrected-token" } }));
    expect(findRow(result.current.groups, saved.id)).toMatchObject({ token: "corrected-token", saving: false, error: null, row });
  });

  it("rejects an invalid token in the provider add form before creating a credential", async () => {
    const create = vi.fn();
    const port = fakePort({ publish: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };
    act(() => result.current.setAddField(ref, { name: "Production", token: "bad token" }));
    act(() => result.current.openAddForm(ref));
    expect(findGroup(result.current.groups, "publish", "netlify")!.addForm).toMatchObject({ visible: true, name: "Production", token: "bad token" });
    await act(() => result.current.createToken(ref));
    expect(findGroup(result.current.groups, "publish", "netlify")!.addForm).toMatchObject({
      saving: false, error: "Hosted tokens must use visible ASCII characters (0x21–0x7E).", name: "Production", token: "bad token",
    });
    expect(result.current.totalCount).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an invalid custom-provider token without clearing the dialog's draft", async () => {
    const create = vi.fn();
    const port = fakePort({ custom: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    act(() => result.current.setCustomAddField({ name: "Example", baseUrl: "https://api.example.com", token: "bad token" }));
    let saved: boolean | undefined;
    await act(async () => { saved = await result.current.createCustomCredential(); });
    expect(saved).toBe(false);
    expect(result.current.customAddForm).toMatchObject({
      name: "Example", baseUrl: "https://api.example.com", token: "bad token", saving: false,
      error: "Hosted tokens must use visible ASCII characters (0x21–0x7E).",
    });
    expect(result.current.totalCount).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it("typing into Token before Name does not clear the saved Name", async () => {
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(findRow(result.current.groups, "cred-1")?.name).toBe("Production");

    // The first field ever touched on this row is Token, NOT Name — the exact repro sequence.
    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { token: "ghp_new_token_never_saved" } }));

    const row = findRow(result.current.groups, "cred-1");
    expect(row?.token).toBe("ghp_new_token_never_saved");
    expect(row?.name).toBe("Production");
  });

  it("a SECOND edit on the same row merges onto its own already-created draft, not the persisted-row fallback", async () => {
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { token: "first-edit" } }));
    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { values: { accountId: "acct-1" } } }));

    const row = findRow(result.current.groups, "cred-1");
    expect(row?.token).toBe("first-edit");
    expect(row?.values).toEqual({ accountId: "acct-1" });
    expect(row?.name).toBe("Production");
  });

  it("drops an edit whose row id has no persisted row (a stale or since-removed row id) rather than seeding a blank draft, proven via replaceToken writing nothing", async () => {
    const update = vi.fn().mockResolvedValue(customCredential({ id: "no-such-row" }));
    const port = fakePort({ custom: { update } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    // "no-such-row" belongs to no real row, so `persistedRow` (`rows?.find(...)`) comes back
    // undefined and the fallback must seed BOTH name and username blank rather than throw or leak
    // some other value. This first patch also supplies a real name so the ready-to-save gate below
    // can pass — name is not the field under test here; username is, since neither `act()` call ever
    // touches it, so whatever `replaceToken` reads for it came entirely from the fallback.
    act(() => result.current.setExistingField({ rowId: "no-such-row", patch: { name: "Recovered Name", token: "tok" } }));
    // A second edit merges onto the already-created draft (not the persistedRow fallback again) — the
    // same guarantee the "SECOND edit" test above pins for a real row.
    act(() => result.current.setExistingField({ rowId: "no-such-row", patch: { values: { accountId: "acct" } } }));

    // Not visible through any provider group (this id belongs to no real row — nothing renders it),
    // so probe the seeded draft indirectly through replaceToken, which reads `existingDrafts` by id
    // regardless of whether the row is real — the same hand-built-row idiom used two tests above.
    const handBuiltRow: AccessTokenRow = {
      kind: "custom",
      providerId: "no-such-row",
      id: "no-such-row",
      name: "Some Other Name",
      rawLabel: "Some Other Name",
      isDefault: false,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      username: "some-other-username",
    };
    await act(() => result.current.replaceToken(handBuiltRow));

    // The seeded draft's username must be "" (the blank fallback) — never handBuiltRow's OWN
    // "some-other-username", and never `undefined` (which would throw inside
    // buildCustomCredentialUpdatePatch's own `.trim()` call before this assertion could even run).
    // "" differs from handBuiltRow.username, so the update patch clears it via the server's `null`
    // sentinel — this exact patch shape is only reachable if the fallback actually produced "".
    // Jini JB22 (b13c6660, 2026-11-29): setExistingField now ignores an id with no persisted row —
    // "before the stores arrive there is no metadata to seed; a blank draft would hide the saved
    // name". No draft is created, so replaceToken sees the hand-built row's own unchanged fields,
    // its ready-to-save gate fails, and nothing is written.
    expect(update).not.toHaveBeenCalled();
    expect(findRow(result.current.groups, "no-such-row")).toBeUndefined();
  });
});

describe("useAccessTokens: removeToken", () => {
  it("a rejected remove surfaces a visible per-row error instead of failing silently", async () => {
    const port = fakePort({
      publish: {
        list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }),
        remove: () => Promise.reject(new Error("network down")),
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    await act(() => result.current.removeToken(target));

    const row = findRow(result.current.groups, "cred-1");
    expect(row).toBeDefined();
    expect(row?.saving).toBe(false);
    expect(row?.error).toBe("Couldn't remove this token: unknown error");
  });
});

describe("useAccessTokens: makeDefault", () => {
  it("a rejected update surfaces a visible per-row error instead of failing silently", async () => {
    const port = fakePort({
      publish: {
        list: () =>
          Promise.resolve({
            credentials: [publishCredential({ isDefault: false }), publishCredential({ id: "cred-2", label: "Staging", isDefault: true })],
            executionMode: "self-hosted-cli",
          }),
        update: () => Promise.reject(new Error("server exploded")),
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    await act(() => result.current.makeDefault(target));

    const row = findRow(result.current.groups, "cred-1");
    expect(row?.saving).toBe(false);
    expect(row?.error).toBe("Couldn't make this token the default: unknown error");
  });
});

describe("useAccessTokens: existing-row username prefill", () => {
  it("a saved custom credential's edit draft prefills its saved username", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential({ username: "example-host-deploy-bot" })] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    const row = findRow(result.current.groups, "custom-1");
    expect(row?.username).toBe("example-host-deploy-bot");
  });

  it("a saved custom credential with no username still prefills empty, not stale or blank-by-accident", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    const row = findRow(result.current.groups, "custom-1");
    expect(row?.username).toBe("");
  });
});

describe("useAccessTokens: replaceToken on a custom row — username-only save (2026-09-01 owner-reported bug)", () => {
  it("saving a changed Username with NO token typed sends a username-only PUT, and never touches connection/label", async () => {
    let captured: unknown;
    const port = fakePort({
      custom: {
        list: () => Promise.resolve({ credentials: [customCredential({ username: "old-user" })] }),
        update: ({ input }) => {
          captured = input;
          return Promise.resolve(customCredential({ username: "leonaburime@gmail.com" }));
        },
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;

    act(() => result.current.setExistingField({ rowId: "custom-1", patch: { username: "leonaburime@gmail.com" } }));
    await act(() => result.current.replaceToken(target));

    expect(captured).toEqual({ username: "leonaburime@gmail.com" });
    const row = findRow(result.current.groups, "custom-1");
    expect(row?.username).toBe("leonaburime@gmail.com");
    expect(row?.error).toBe(null);
  });

  it("clearing a saved Username with no token typed sends the server's `null` clear sentinel, not a blank string", async () => {
    let captured: unknown;
    const port = fakePort({
      custom: {
        list: () => Promise.resolve({ credentials: [customCredential({ username: "old-user" })] }),
        update: ({ input }) => {
          captured = input;
          return Promise.resolve(customCredential());
        },
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;

    act(() => result.current.setExistingField({ rowId: "custom-1", patch: { username: "" } }));
    await act(() => result.current.replaceToken(target));

    expect(captured).toEqual({ username: null });
  });

  it("does nothing (no API call) when nothing was actually changed — same 'no diff to send' rule as name-only replace", async () => {
    let updateCalled = false;
    const port = fakePort({
      custom: {
        list: () => Promise.resolve({ credentials: [customCredential({ username: "old-user" })] }),
        update: () => {
          updateCalled = true;
          return Promise.resolve(customCredential({ username: "old-user" }));
        },
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;

    await act(() => result.current.replaceToken(target));

    expect(updateCalled).toBe(false);
  });
});

/**
 * Regression coverage for the same class of bug `use-taxonomy.hooks.ts`'s own content-refresh suite
 * fixed first (see that file's header): `custom_credential_set_username`/`custom_credential_set_token`
 * (`apps/website/src/features/custom-credentials/agent-tools.ts`) are agent-callable, so an assistant
 * repairing a saved credential's username after a 401 used to leave this screen showing the stale
 * value until a manual reload.
 *
 * `port.custom.list` is reassigned mid-test (this fake's own per-call override shape, not a mutable
 * seed array like `createFakePostsListPort`'s) to stand in for the write landing server-side, mirroring
 * `use-media.hooks.unit.test.tsx`'s identical `port.listMedia = () => new Promise(() => {})` reuse of
 * the same fake for a second scripted response. Driven through the REAL `lib/content-refresh-bus`,
 * same choice `use-taxonomy.hooks.ts` makes and for the same reason.
 */
describe("useAccessTokens — content refresh bus", () => {
  afterEach(() => resetContentRefreshBus());

  it("re-reads all three stores when a content refresh fires, so an assistant-written credential shows up without a reload", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(result.current.totalCount).toBe(1);

    // The assistant's tool call landing server-side. The screen has no way to know it happened.
    port.custom.list = () =>
      Promise.resolve({ credentials: [customCredential(), customCredential({ id: "custom-2", label: "Second host" })] });

    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.totalCount).toBe(2));
  });

  it("refreshes on a notification that names access-tokens, and ignores one that names only other resources", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(result.current.totalCount).toBe(1);

    port.custom.list = () =>
      Promise.resolve({ credentials: [customCredential(), customCredential({ id: "custom-2", label: "Second host" })] });

    act(() => publishContentRefresh({ resources: ["taxonomy"] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.totalCount).toBe(1);

    act(() => publishContentRefresh({ resources: [ACCESS_TOKENS_RESOURCE] }));
    await waitFor(() => expect(result.current.totalCount).toBe(2));
  });

  it("stops re-reading once unmounted", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const listSpy = vi.spyOn(port.custom, "list");
    const { result, unmount } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    const callsWhileMounted = listSpy.mock.calls.length;
    unmount();
    act(() => publishContentRefresh());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(listSpy).toHaveBeenCalledTimes(callsWhileMounted);
  });

  /**
   * `reloadAllStores` (fired by `triggerReload` above, fire-and-forget via `void reloadAllStores()`
   * so `useContentRefreshSubscription`'s `onRefresh: () => void` contract compiles) awaited all
   * three stores with no `try`/`catch` at all: a rejected store list turned every content-refresh
   * reload into an unhandled promise rejection, with `loadError` staying `null` forever and no way
   * for the operator to tell a background refresh had failed. Asserting only "no exception escapes"
   * would pass for the wrong reason (an unhandled rejection does not throw synchronously) — this
   * asserts the rejection actually surfaces as visible state.
   */
  it("a background reload keeps the publish and source-control inventories it could not re-read, while applying the custom one", async () => {
    const port = fakePort({
      publish: { list: async () => ({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }) },
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.totalCount).toBe(2));
    port.publish.list = () => Promise.reject(new Error("publish store down"));
    port.sourceControl.list = () => Promise.reject(new Error("source store down"));
    port.custom.list = () => Promise.resolve({ credentials: [customCredential(), customCredential({ id: "custom-2", label: "Second host" })] });
    act(() => publishContentRefresh());
    await waitFor(() => expect(result.current.totalCount).toBe(3));
    expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error");
    expect(findRow(result.current.groups, publishCredential().id)).toBeDefined();
  });

  it("a rejected background reload surfaces a visible load error instead of failing silently", async () => {
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(result.current.loadError).toBe(null);

    port.custom.list = () => Promise.reject(new Error("network down"));

    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error"));
  });
});

/**
 * Regression coverage for the 2026-09-05 Gemini audit's four `reloadAllStores` findings — all
 * CONFIRMED against source (see `use-access-tokens.hooks.ts`'s own updated doc comments for each).
 */
describe("useAccessTokens: reloadAllStores hardening (2026-09-05 Gemini audit)", () => {
  afterEach(() => resetContentRefreshBus());

  it("clears a stale initial-load error once a background reload succeeds, instead of masking the success forever (claim a)", async () => {
    const port = fakePort({ custom: { list: () => Promise.reject(new Error("custom down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error"));

    // The store recovers, and a content refresh fires a background reload.
    port.custom.list = () => Promise.resolve({ credentials: [customCredential()] });
    act(() => publishContentRefresh());

    // `publishQuery.error`/`sourceControlQuery.error`/`customQuery.error` (the INITIAL fetch's own
    // state) never reset — only `hasReloadedOnce` gating them out lets this go to `null`.
    await waitFor(() => expect(result.current.loadError).toBe(null));
    expect(result.current.totalCount).toBe(1);
  });

  it("keeps the other two stores' fresh reload data when only one store's reload rejects, instead of Promise.all discarding all three (claim b)", async () => {
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }) },
      sourceControl: { list: () => Promise.resolve({ credentials: [sourceControlCredential()] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(result.current.totalCount).toBe(2);

    // A just-revoked source-control token, reloaded fresh — landing correctly must not depend on
    // the unrelated custom store's own reload succeeding.
    port.sourceControl.list = () => Promise.resolve({ credentials: [] });
    port.custom.list = () => Promise.reject(new Error("custom down"));
    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.totalCount).toBe(1));
    expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error");
  });

  it("discards an older in-flight reload's result once a newer reload has already landed, instead of overwriting fresher data (claim c)", async () => {
    const pendingResolvers: Array<(v: { credentials: AdminCustomCredentialSummary[] }) => void> = [];
    const port = fakePort({
      custom: { list: () => new Promise<{ credentials: AdminCustomCredentialSummary[] }>((resolve) => pendingResolvers.push(resolve)) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(pendingResolvers.length).toBe(1));
    pendingResolvers[0]({ credentials: [] }); // initial load
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => publishContentRefresh()); // reload #1 (older) — held open
    await waitFor(() => expect(pendingResolvers.length).toBe(2));
    act(() => publishContentRefresh()); // reload #2 (newer) — held open
    await waitFor(() => expect(pendingResolvers.length).toBe(3));

    // The NEWER reload resolves first, with fresh data.
    pendingResolvers[2]({ credentials: [customCredential({ id: "fresh", label: "Fresh" })] });
    await waitFor(() => expect(result.current.totalCount).toBe(1));

    // The OLDER reload resolves last, with stale (empty) data — must be discarded, not applied.
    pendingResolvers[1]({ credentials: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.totalCount).toBe(1);
    expect(findRow(result.current.groups, "fresh")).toBeDefined();
  });
});

describe("useWiredAccessTokens: t identity stability (2026-09-05 Gemini audit claim d)", () => {
  it("returns a referentially stable t across re-renders when locale does not change, so reloadAllStores's useCallback (and its content-refresh subscription) is not rebuilt every render", async () => {
    listPublishCredentials.mockResolvedValue({ credentials: [], executionMode: "self-hosted-cli" });
    listSourceControlCredentials.mockResolvedValue({ credentials: [] });
    listCustomCredentials.mockResolvedValue({ credentials: [] });

    const { result, rerender } = renderHook(() => useWiredAccessTokens(), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const firstT = result.current.t;

    rerender();
    rerender();

    expect(result.current.t).toBe(firstT);
  });
});

describe("useAccessTokens: initial load errors — accessTokensLoadError's publish/source-control/custom priority", () => {
  it("surfaces a rejected PUBLISH list as the load error on first load", async () => {
    const port = fakePort({ publish: { list: () => Promise.reject(new Error("publish down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error"));
  });

  it("surfaces a rejected SOURCE-CONTROL list as the load error when publish succeeds", async () => {
    const port = fakePort({ sourceControl: { list: () => Promise.reject(new Error("source-control down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error"));
  });

  it("surfaces a rejected CUSTOM list as the load error when the other two stores succeed", async () => {
    const port = fakePort({ custom: { list: () => Promise.reject(new Error("custom down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load saved access tokens: unknown error"));
  });
});

describe("useAccessTokens: openAddForm / closeAddForm / setAddField", () => {
  it("openAddForm makes exactly that provider's add form visible, leaving every other provider's form untouched", async () => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "vercel" };

    act(() => result.current.openAddForm(ref));

    expect(findGroup(result.current.groups, "publish", "vercel")?.addForm.visible).toBe(true);
    expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.visible).toBe(false);
  });

  it("setAddField merges into that provider's own draft, not any other provider's", async () => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "vercel" };

    act(() => result.current.setAddField(ref, { name: "Staging" }));
    act(() => result.current.setAddField(ref, { token: "tok-1" }));

    const form = findGroup(result.current.groups, "publish", "vercel")?.addForm;
    expect(form?.name).toBe("Staging");
    expect(form?.token).toBe("tok-1");
    expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.name).toBe("");
  });

  it("closeAddForm resets that provider's form back to blank and invisible", async () => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "vercel" };

    act(() => result.current.openAddForm(ref));
    act(() => result.current.setAddField(ref, { name: "Staging", token: "tok" }));
    act(() => result.current.closeAddForm(ref));

    expect(findGroup(result.current.groups, "publish", "vercel")?.addForm).toEqual({
      visible: false,
      name: "",
      token: "",
      values: {},
      username: "",
      worksFor: [],
      readyToSave: false,
      saving: false,
      error: null,
    });
  });
});

describe("useAccessTokens: createToken", () => {
  it("does nothing (no API call) when the form is not ready to save (blank name)", async () => {
    const create = vi.fn();
    const port = fakePort({ publish: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).not.toHaveBeenCalled();
  });

  it("rejects with a visible duplicate-name error, with no API call, when the name collides with an already-saved row for the same provider", async () => {
    const create = vi.fn();
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential({ providerId: "netlify", label: "Prod" })], executionMode: "self-hosted-cli" }), create },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "Prod", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).not.toHaveBeenCalled();
    expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.error).toBe('A token named "Prod" already exists for Netlify.');
  });

  it("creates a new PUBLISH credential and merges it into that provider's rows (mergeCredential's publish branch)", async () => {
    const port = fakePort({ publish: { create: () => Promise.resolve(publishCredential({ id: "new-1", providerId: "netlify", label: "New" })) } });
    const create = vi.spyOn(port.publish, "create");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: " New ", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).toHaveBeenCalledExactlyOnceWith({
      label: "New", connection: { providerId: "netlify", token: "tok" }, isDefault: undefined, worksFor: [],
    });

    const group = findGroup(result.current.groups, "publish", "netlify")!;
    expect(group.rows.map((r) => r.row.id)).toContain("new-1");
    expect(group.addForm).toEqual({ visible: false, name: "", token: "", values: {}, username: "", worksFor: [], readyToSave: false, saving: false, error: null });
  });

  it("creates a new SOURCE-CONTROL credential and merges it into that provider's rows (mergeCredential's source-control branch)", async () => {
    const port = fakePort({ sourceControl: { create: () => Promise.resolve(sourceControlCredential({ id: "sc-new-1", providerId: "gitlab", label: "New" })) } });
    const create = vi.spyOn(port.sourceControl, "create");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "source-control" as const, providerId: "gitlab" };

    act(() => result.current.setAddField(ref, { name: " New ", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).toHaveBeenCalledExactlyOnceWith({
      label: "New", connection: { providerId: "gitlab", token: "tok" }, isDefault: undefined,
    });

    expect(findGroup(result.current.groups, "source-control", "gitlab")!.rows.map((r) => r.row.id)).toContain("sc-new-1");
    expect(findGroup(result.current.groups, "source-control", "gitlab")?.addForm).toMatchObject({ name: "", token: "", saving: false, error: null });
  });

  it.each<{
    kind: "publish" | "source-control";
    providerId: string;
    values: Readonly<Record<string, string>>;
    connection: Readonly<Record<string, string>>;
  }>([
    { kind: "publish" as const, providerId: "cloudflare-pages", values: { accountId: " acct-123 " }, connection: { providerId: "cloudflare-pages", token: "tok", accountId: "acct-123" } },
    { kind: "source-control" as const, providerId: "bitbucket", values: { username: " bb-user " }, connection: { providerId: "bitbucket", token: "tok", username: "bb-user" } },
  ])("creates a $providerId credential with its required descriptor fields", async ({ kind, providerId, values, connection }) => {
    const saved = kind === "publish"
      ? publishCredential({ id: "extra-new", providerId, label: "New" })
      : sourceControlCredential({ id: "extra-new", providerId, label: "New" });
    const create = vi.fn().mockResolvedValue(saved);
    const port = fakePort(kind === "publish" ? { publish: { create } } : { sourceControl: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind, providerId };
    act(() => result.current.setAddField(ref, { name: " New ", token: "tok", values }));
    await act(() => result.current.createToken(ref));
    expect(create).toHaveBeenCalledExactlyOnceWith({ label: "New", connection, isDefault: undefined, ...(kind === "publish" ? { worksFor: [] } : {}) });
    expect(findRow(result.current.groups, "extra-new")?.row.name).toBe("New");
    expect(findGroup(result.current.groups, kind, providerId)?.addForm).toMatchObject({ name: "", token: "", values: {}, saving: false, error: null });
  });

  it("a rejected create with a plain Error surfaces the generic save-error message (accessTokenSubmitErrorMessage's generic branch)", async () => {
    const port = fakePort({ publish: { create: () => Promise.reject(new Error("network down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "New", token: "tok" }));
    await act(() => result.current.createToken(ref));

    const group = findGroup(result.current.groups, "publish", "netlify")!;
    expect(group.addForm.error).toBe("Couldn't save this token: unknown error");
    expect(group.addForm.saving).toBe(false);
  });

  it("a server-detected duplicate label (race with another tab/session) surfaces the same duplicate-name message as the client precheck (accessTokenSubmitErrorMessage's duplicate-label branch)", async () => {
    const port = fakePort({ publish: { create: () => Promise.reject(new ApiError({ message: "Conflict", status: 409 }, { code: "DUPLICATE_LABEL" })) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "New", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.error).toBe('A token named "New" already exists for Netlify.');
  });

  it("a server VALIDATION rejection surfaces the server's own detail text, not a generic message (accessTokenSubmitErrorMessage's validation branch)", async () => {
    const port = fakePort({
      publish: { create: () => Promise.reject(new ApiError({ message: "Bad request", status: 400 }, { code: "VALIDATION", body: { detail: "Token looks malformed" } })) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "New", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(findGroup(result.current.groups, "publish", "netlify")?.addForm.error).toBe("Couldn't save this token: Token looks malformed");
  });
});

describe("useAccessTokens: replaceToken on a PUBLISH/SOURCE-CONTROL row (non-custom)", () => {
  it("does nothing (no API call) when the replace form is not ready to save (blank name)", async () => {
    const update = vi.fn();
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { name: "" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).not.toHaveBeenCalled();
  });

  it("rejects with a visible duplicate-name error, with no API call, when renaming to another saved row's name for the same provider", async () => {
    const update = vi.fn();
    const port = fakePort({
      publish: {
        list: () =>
          Promise.resolve({
            credentials: [publishCredential({ id: "cred-1", label: "Prod" }), publishCredential({ id: "cred-2", label: "Staging", isDefault: false })],
            executionMode: "self-hosted-cli",
          }),
        update,
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-2")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-2", patch: { name: "Prod" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).not.toHaveBeenCalled();
    expect(findRow(result.current.groups, "cred-2")?.error).toBe('A token named "Prod" already exists for GitHub Pages.');
  });

  it("renames and rotates a PUBLISH row's token, merging the server's result (mergeCredential's publish branch)", async () => {
    const port = fakePort({
      publish: {
        list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }),
        update: ({ id }) => Promise.resolve(publishCredential({ id, label: "Renamed" })),
      },
    });
    const update = vi.spyOn(port.publish, "update");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { name: "Renamed", token: "ghp_new" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "cred-1", input: { label: "Renamed", connection: { providerId: "github-pages", token: "ghp_new" } } });
    expect(findRow(result.current.groups, "cred-1")?.token).toBe("");

    const row = findRow(result.current.groups, "cred-1");
    expect(row?.row.name).toBe("Renamed");
    expect(row?.saving).toBe(false);
    expect(row?.error).toBe(null);
  });

  it("leaves every OTHER saved row for the same provider unchanged when replacing one of several (mergeRaw's own no-match pass-through)", async () => {
    const port = fakePort({
      publish: {
        list: () =>
          Promise.resolve({
            credentials: [publishCredential({ id: "cred-1", label: "Production" }), publishCredential({ id: "cred-2", label: "Staging", isDefault: false })],
            executionMode: "self-hosted-cli",
          }),
        update: ({ id }) => Promise.resolve(publishCredential({ id, label: "Renamed" })),
      },
    });
    const update = vi.spyOn(port.publish, "update");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { name: "Renamed", token: "tok" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "cred-1", input: { label: "Renamed", connection: { providerId: "github-pages", token: "tok" } } });
    expect(findRow(result.current.groups, "cred-1")?.token).toBe("");

    expect(findRow(result.current.groups, "cred-1")?.row.name).toBe("Renamed");
    expect(findRow(result.current.groups, "cred-2")?.row.name).toBe("Staging");
  });

  it("renames a SOURCE-CONTROL row, merging the server's result (mergeCredential's source-control branch)", async () => {
    const port = fakePort({
      sourceControl: {
        list: () => Promise.resolve({ credentials: [sourceControlCredential()] }),
        update: ({ id }) => Promise.resolve(sourceControlCredential({ id, label: "Renamed" })),
      },
    });
    const update = vi.spyOn(port.sourceControl, "update");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "sc-1")!.row;

    act(() => result.current.setExistingField({ rowId: "sc-1", patch: { name: "Renamed", token: "tok" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "sc-1", input: { label: "Renamed", connection: { providerId: "gitlab", token: "tok" } } });
    expect(findRow(result.current.groups, "sc-1")?.token).toBe("");

    expect(findRow(result.current.groups, "sc-1")?.row.name).toBe("Renamed");
  });

  it("rotates a PUBLISH token without sending an unchanged label", async () => {
    const update = vi.fn().mockResolvedValue(publishCredential());
    const port = fakePort({ publish: {
      list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }), update,
    } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;
    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { token: "ghp_rotated" } }));
    await act(() => result.current.replaceToken(target));
    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "cred-1", input: { connection: { providerId: "github-pages", token: "ghp_rotated" } } });
    expect(findRow(result.current.groups, "cred-1")).toMatchObject({ token: "", saving: false, error: null });
  });

  it("a rejected replace surfaces the save-error message on that row (accessTokenSubmitErrorMessage via replaceToken's catch)", async () => {
    const port = fakePort({
      publish: {
        list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }),
        update: () => Promise.reject(new Error("network down")),
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { name: "Renamed", token: "ghp_new" } }));
    await act(() => result.current.replaceToken(target));

    expect(findRow(result.current.groups, "cred-1")?.error).toBe("Couldn't save this token: unknown error");
  });
});

describe("useAccessTokens: replaceCustomCredential — duplicate name and rejection", () => {
  it("evaluates row.username's own '' fallback when the row has never been given one, with no prior draft (replaceCustomCredential's not-yet-drafted row shape)", async () => {
    const update = vi.fn();
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential()] }), update }, // no `username` override — the row's own `username` stays undefined.
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;
    expect(target.username).toBeUndefined();

    // No prior `setExistingField` — `replaceCustomCredential` builds its draft from the row itself,
    // which is what evaluates `row.username ?? ""`. Nothing changed (no draft, no token), so this
    // stays a no-op — same "no diff to send" rule the sibling test right below already pins for a
    // row that DOES have a saved username.
    await act(() => result.current.replaceToken(target));

    expect(update).not.toHaveBeenCalled();
  });

  it("rejects with a visible duplicate-name error, with no API call, when renaming to another saved custom credential's name", async () => {
    const update = vi.fn();
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential({ id: "custom-1", label: "example-host.io deploy" }), customCredential({ id: "custom-2", label: "Other" })] }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-2")!.row;

    act(() => result.current.setExistingField({ rowId: "custom-2", patch: { name: "example-host.io deploy" } }));
    await act(() => result.current.replaceToken(target));

    expect(update).not.toHaveBeenCalled();
    expect(findRow(result.current.groups, "custom-2")?.error).toBe('A token named "example-host.io deploy" already exists for this workspace.');
  });

  it("a rejected custom update surfaces the save-error message on that row", async () => {
    const port = fakePort({
      custom: {
        list: () => Promise.resolve({ credentials: [customCredential()] }),
        update: () => Promise.reject(new Error("network down")),
      },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;

    act(() => result.current.setExistingField({ rowId: "custom-1", patch: { username: "new-user" } }));
    await act(() => result.current.replaceToken(target));

    expect(findRow(result.current.groups, "custom-1")?.error).toBe("Couldn't save this token: unknown error");
  });
});

describe("useAccessTokens: removeToken — success paths (mergeCredential/refetchStore's counterparts for a clean delete)", () => {
  it("removing a CUSTOM row calls port.custom.remove then re-reads the custom store", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential({ id: "custom-1" })] }), remove },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "custom-1")!.row;

    port.custom.list = () => Promise.resolve({ credentials: [] });
    await act(() => result.current.removeToken(target));

    expect(remove).toHaveBeenCalledWith({ id: "custom-1" });
    expect(findRow(result.current.groups, "custom-1")).toBeUndefined();
  });

  it("removing a PUBLISH row calls port.publish.remove then re-fetches the publish store", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }), remove },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    port.publish.list = () => Promise.resolve({ credentials: [], executionMode: "self-hosted-cli" });
    await act(() => result.current.removeToken(target));

    expect(remove).toHaveBeenCalledWith({ id: "cred-1" });
    expect(findRow(result.current.groups, "cred-1")).toBeUndefined();
  });

  it("removing a SOURCE-CONTROL row calls port.sourceControl.remove then re-fetches the source-control store (refetchStore's else branch)", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const port = fakePort({
      sourceControl: { list: () => Promise.resolve({ credentials: [sourceControlCredential()] }), remove },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "sc-1")!.row;

    port.sourceControl.list = () => Promise.resolve({ credentials: [] });
    await act(() => result.current.removeToken(target));

    expect(remove).toHaveBeenCalledWith({ id: "sc-1" });
    expect(findRow(result.current.groups, "sc-1")).toBeUndefined();
  });
});

describe("useAccessTokens: makeDefault — already-default no-op, and a successful promotion", () => {
  it("does nothing (no API call) when the row is already the default", async () => {
    const update = vi.fn();
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential({ isDefault: true })], executionMode: "self-hosted-cli" }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    await act(() => result.current.makeDefault(target));

    expect(update).not.toHaveBeenCalled();
  });

  it("makes a non-default row the default, then re-fetches the store (refetchStore's publish branch)", async () => {
    let credentials = [publishCredential({ isDefault: false }), publishCredential({ id: "cred-2", label: "Staging", isDefault: true })];
    const port = fakePort({
      publish: {
        list: () =>
          Promise.resolve({
            credentials,
            executionMode: "self-hosted-cli",
          }),
        update: async ({ id, input: patch }) => {
          credentials = credentials.map((row) => ({ ...row, isDefault: row.id === id ? patch.isDefault ?? row.isDefault : false }));
          return credentials.find((row) => row.id === id)!;
        },
      },
    });
    const update = vi.spyOn(port.publish, "update");
    const list = vi.spyOn(port.publish, "list");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    act(() => result.current.setExistingField({ rowId: "cred-1", patch: { token: "must-not-send-on-default" } }));
    await act(() => result.current.makeDefault(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "cred-1", input: { isDefault: true, connection: undefined } });
    expect(list).toHaveBeenCalledTimes(2);
    expect(findRow(result.current.groups, "cred-1")?.row.isDefault).toBe(true);
    expect(findRow(result.current.groups, "cred-2")?.row.isDefault).toBe(false);
    const row = findRow(result.current.groups, "cred-1");
    expect(row?.saving).toBe(false);
    expect(row?.error).toBe(null);
  });

  // terra review 2026-09-20: the server confirms a promotion, but the reconcile refetch that follows
  // it (`refetchStore`) is a separate network call and can fail on its own — a real transient blip,
  // not a sign the promotion itself failed. The old `makeDefault` awaited both inside one try/catch,
  // so a refetch failure reported the whole thing as failed AND left the pre-promotion list on
  // screen, even though the write had already landed. Same bug, same fix as deployment's
  // `withPromotedDefault` (commit 5deaf6f12): splice the server's own confirmed response into local
  // state first, then treat the reconcile as best-effort.
  it("a promotion that landed shows the new default even when the reconcile refetch after it fails", async () => {
    let listCalls = 0;
    const port = fakePort({
      publish: {
        list: () => {
          listCalls += 1;
          if (listCalls === 1) {
            return Promise.resolve({
              credentials: [publishCredential({ isDefault: false }), publishCredential({ id: "cred-2", label: "Staging", isDefault: true })],
              executionMode: "self-hosted-cli",
            });
          }
          return Promise.reject(new Error("refetch down"));
        },
        update: ({ id }) => Promise.resolve(publishCredential({ id, isDefault: true })),
      },
    });
    const update = vi.spyOn(port.publish, "update");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;

    await act(() => result.current.makeDefault(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "cred-1", input: { isDefault: true, connection: undefined } });

    const row = findRow(result.current.groups, "cred-1");
    expect(row?.error).toBe(null);
    expect(row?.saving).toBe(false);
    expect(row?.row.isDefault).toBe(true);
    // The promotion must also UN-default the provider's previous default, the other half of
    // `withPromotedDefault`. Without this line the test passed with the promoted row merely replaced
    // in place, leaving two defaults for one provider on screen.
    expect(findRow(result.current.groups, "cred-2")?.row.isDefault).toBe(false);
  });

  // Same failure, source-control store: `applyPromotedDefault`'s second branch. With that branch
  // writing the wrong store, or replacing only the promoted row, the publish-only test above still
  // passed.
  it("a source-control promotion that landed shows the new default even when the reconcile refetch after it fails", async () => {
    let listCalls = 0;
    const port = fakePort({
      sourceControl: {
        list: () => {
          listCalls += 1;
          if (listCalls === 1) {
            return Promise.resolve({
              credentials: [sourceControlCredential({ isDefault: false }), sourceControlCredential({ id: "sc-2", label: "Mirror", isDefault: true })],
            });
          }
          return Promise.reject(new Error("refetch down"));
        },
        update: ({ id }) => Promise.resolve(sourceControlCredential({ id, isDefault: true })),
      },
    });
    const update = vi.spyOn(port.sourceControl, "update");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(findRow(result.current.groups, "sc-1")).toBeDefined());
    const target = findRow(result.current.groups, "sc-1")!.row;

    await act(() => result.current.makeDefault(target));

    expect(update).toHaveBeenCalledExactlyOnceWith({ id: "sc-1", input: { isDefault: true, connection: undefined } });

    const row = findRow(result.current.groups, "sc-1");
    expect(row?.error).toBe(null);
    expect(row?.saving).toBe(false);
    expect(row?.row.isDefault).toBe(true);
    expect(findRow(result.current.groups, "sc-2")?.row.isDefault).toBe(false);
  });
});

describe("useAccessTokens: custom add-form draft + reset", () => {
  it("setCustomAddField merges into the draft without touching other fields", async () => {
    const port = fakePort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: "example-host.io" }));
    act(() => result.current.setCustomAddField({ baseUrl: "https://api.example-host.io" }));

    expect(result.current.customAddForm.name).toBe("example-host.io");
    expect(result.current.customAddForm.baseUrl).toBe("https://api.example-host.io");
  });

  it("resetCustomAddForm clears every field back to blank and clears busy/error state", async () => {
    const port = fakePort({ custom: { create: () => Promise.reject(new Error("network down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: "example-host.io", token: "tok", baseUrl: "https://api.example.com" }));
    await act(() => result.current.createCustomCredential());
    expect(result.current.customAddForm.error).not.toBeNull();

    act(() => result.current.resetCustomAddForm());

    expect(result.current.customAddForm).toEqual({ name: "", category: "general", baseUrl: "", additionalHosts: "", token: "", username: "", worksFor: [], saving: false, error: null });
  });
});

describe("useAccessTokens: createCustomCredential", () => {
  it("returns false and makes no API call when the form is not ready to save (invalid base URL)", async () => {
    const create = vi.fn();
    const port = fakePort({ custom: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: "example-host.io", token: "tok", baseUrl: "not-a-url" }));
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.createCustomCredential();
    });

    expect(ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects with a visible workspace-wide duplicate-name error, with no API call", async () => {
    const create = vi.fn();
    const port = fakePort({
      custom: { list: () => Promise.resolve({ credentials: [customCredential({ label: "example-host.io deploy" })] }), create },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: "example-host.io deploy", token: "tok", baseUrl: "https://api.example.com" }));
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.createCustomCredential();
    });

    expect(ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(result.current.customAddForm.error).toBe('A token named "example-host.io deploy" already exists for this workspace.');
  });

  it("creates a new custom credential, appends it, resets the form, and returns true", async () => {
    const port = fakePort({ custom: { create: () => Promise.resolve(customCredential({ id: "custom-new", label: "New host" })) } });
    const create = vi.spyOn(port.custom, "create");
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: " New host ", category: "hosting", token: "tok", baseUrl: " https://api.example.com ", username: " example-host-user ", additionalHosts: " https://machines.example-host.dev, https://uploads.example.com\nhttps://status.example.com " }));
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.createCustomCredential();
    });

    expect(create).toHaveBeenCalledExactlyOnceWith({
      label: "New host",
      scope: "site",
      worksFor: [],
      category: "hosting",
      baseUrl: "https://api.example.com",
      additionalHosts: ["https://machines.example-host.dev", "https://uploads.example.com", "https://status.example.com"],
      connection: { token: "tok", username: "example-host-user" },
    });
    expect(ok).toBe(true);
    expect(findRow(result.current.groups, "custom-new")).toBeDefined();
    expect(result.current.customAddForm).toEqual({ name: "", category: "general", baseUrl: "", additionalHosts: "", token: "", username: "", worksFor: [], saving: false, error: null });
  });

  it("a rejected create surfaces the save-error message and returns false", async () => {
    const port = fakePort({ custom: { create: () => Promise.reject(new Error("network down")) } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());

    act(() => result.current.setCustomAddField({ name: "New host", token: "tok", baseUrl: "https://api.example.com" }));
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.createCustomCredential();
    });

    expect(ok).toBe(false);
    expect(result.current.customAddForm.error).toBe("Couldn't save this token: unknown error");
  });
});

/**
 * Bucket 3 coverage (per this dispatch's own taxonomy): `mergeCredential`/`refetchStore`'s
 * `prev ?? []` fallbacks, and every `rows ?? []`/`existingDrafts[row.id] ?? {...}` guard in
 * `createToken`/`replaceToken`/`replaceCustomCredential`/`createCustomCredential`, all protect
 * against being called before this hook's own THREE-store initial load has resolved
 * (`publishCredentials`/`sourceControlCredentials`/`customCredentials`/`rows` all start `undefined`
 * and only become arrays once every store's `list()` settles). `AccessTokensTab.tsx` structurally
 * cannot trigger this today — every Create/Replace/Remove button lives behind `controller.groups
 * !== undefined`'s own loading gate — but nothing in the CONTROLLER's own exported surface enforces
 * that, so an out-of-band caller (a race between two fast actions, or a future agent-tool call
 * bypassing the rendered form) genuinely could. Kept, not deleted, and exercised by calling the
 * controller directly against a port whose `list()` calls never resolve, which pins `rows`/the
 * three credential-list states at `undefined` for the whole test with no timing race to get wrong.
 */
describe("useAccessTokens: actions called before the initial load resolves (defensive `?? []`/`?? {}` fallbacks)", () => {
  function neverResolvingPort(overrides: Parameters<typeof createFakeAccessTokensPort>[0] = {}) {
    return fakePort({
      publish: { list: () => new Promise(() => undefined), ...overrides.publish },
      sourceControl: { list: () => new Promise(() => undefined), ...overrides.sourceControl },
      custom: { list: () => new Promise(() => undefined), ...overrides.custom },
    });
  }

  function pendingInitialPort(overrides: Parameters<typeof createFakeAccessTokensPort>[0] = {}) {
    function deferred<Value>() {
      let resolve!: (value: Value) => void;
      const promise = new Promise<Value>((done) => { resolve = done; });
      return { promise, resolve };
    }
    const publish = deferred<Awaited<ReturnType<ReturnType<typeof fakePort>["publish"]["list"]>>>();
    const sourceControl = deferred<Awaited<ReturnType<ReturnType<typeof fakePort>["sourceControl"]["list"]>>>();
    const custom = deferred<Awaited<ReturnType<ReturnType<typeof fakePort>["custom"]["list"]>>>();
    const port = fakePort({
      publish: { ...overrides.publish, list: () => publish.promise },
      sourceControl: { ...overrides.sourceControl, list: () => sourceControl.promise },
      custom: { ...overrides.custom, list: () => custom.promise },
    });
    return { port, publish, sourceControl, custom };
  }

  it.each(["publish", "source-control"] as const)("can promote a %s credential before its initial inventory has settled", async (kind) => {
    const saved = kind === "publish" ? publishCredential({ isDefault: false }) : sourceControlCredential({ isDefault: false });
    const promoted = { ...saved, isDefault: true };
    const update = vi.fn().mockResolvedValue(promoted);
    const initial = pendingInitialPort(kind === "publish" ? { publish: { update } } : { sourceControl: { update } });
    let requested = false;
    const listPublish = initial.port.publish.list;
    const listSourceControl = initial.port.sourceControl.list;
    initial.port.publish.list = () => { if (kind === "publish") requested = true; return listPublish(); };
    initial.port.sourceControl.list = () => { if (kind === "source-control") requested = true; return listSourceControl(); };
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port: initial.port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(requested).toBe(true));
    const row: AccessTokenRow = {
      kind, providerId: saved.providerId, id: saved.id, name: saved.label, rawLabel: saved.label,
      isDefault: false, createdAt: saved.createdAt, updatedAt: saved.updatedAt,
    };
    // The initial requests remain pending; the reconciliation reads the confirmed server state.
    if (kind === "publish") initial.port.publish.list = async () => ({ credentials: [promoted as AdminPublishCredentialSummary], executionMode: "self-hosted-cli" });
    else initial.port.sourceControl.list = async () => ({ credentials: [promoted] });
    await act(() => result.current.makeDefault(row));
    expect(update).toHaveBeenCalledWith({ id: saved.id, input: { isDefault: true, connection: undefined } });
    await act(async () => {
      initial.custom.resolve({ credentials: [] });
      if (kind === "publish") initial.sourceControl.resolve({ credentials: [] });
      else initial.publish.resolve({ credentials: [], executionMode: "self-hosted-cli" });
    });
    await waitFor(() => expect(findRow(result.current.groups, saved.id)?.row.isDefault).toBe(true));
    expect(findRow(result.current.groups, saved.id)).toMatchObject({ saving: false, error: null });
    await act(async () => {
      if (kind === "publish") initial.publish.resolve({ credentials: [promoted as AdminPublishCredentialSummary], executionMode: "self-hosted-cli" });
      else initial.sourceControl.resolve({ credentials: [promoted] });
    });
    expect(findRow(result.current.groups, saved.id)?.row.isDefault).toBe(true);
  });

  // Pins use-access-tokens.hooks.ts:746 — rows?.length ?? 0 while the initial lists are pending.
  it("reports zero counts while loading, then counts both saved credentials after the lists resolve", async () => {
    const initial = pendingInitialPort();
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port: initial.port, t: T, locale: "en" }), { wrapper });

    expect(result.current.groups).toBeUndefined();
    expect(result.current.totalCount).toBe(0);
    expect(result.current.matchCount).toBe(0);

    await act(async () => {
      initial.publish.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" });
      initial.sourceControl.resolve({ credentials: [sourceControlCredential()] });
      initial.custom.resolve({ credentials: [] });
    });

    await waitFor(() => expect(result.current.totalCount).toBe(2));
    expect(result.current.matchCount).toBe(2);
  });

  it("createToken evaluates the addForms-not-yet-created fallback and exits via readyToSave when nothing was ever typed", async () => {
    const create = vi.fn();
    const port = neverResolvingPort({ publish: { create } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    const ref = { kind: "publish" as const, providerId: "netlify" };

    await act(() => result.current.createToken(ref));

    expect(create).not.toHaveBeenCalled();
  });

  it("createToken proceeds through accessTokenNameTaken's rows-not-yet-loaded fallback and mergeCredential's publish-not-yet-seeded fallback", async () => {
    const create = vi.fn().mockResolvedValue(publishCredential({ id: "new-1", providerId: "netlify", label: "New" }));
    const initial = pendingInitialPort({ publish: { create } });
    const { port } = initial;
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    const ref = { kind: "publish" as const, providerId: "netlify" };

    act(() => result.current.setAddField(ref, { name: "New", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).toHaveBeenCalledTimes(1);
    // Settle the OTHER stores first: only this action's merge can supply the new row.
    await act(async () => {
      initial.sourceControl.resolve({ credentials: [] });
      initial.custom.resolve({ credentials: [] });
    });
    await waitFor(() => expect(findRow(result.current.groups, "new-1")?.row.name).toBe("New"));
    expect(findGroup(result.current.groups, ref.kind, ref.providerId)?.addForm).toMatchObject({ saving: false, error: null, name: "", token: "" });
    // The initial server read subsequently agrees with the successful create.
    await act(async () => {
      initial.publish.resolve({ credentials: [await create.mock.results[0]!.value], executionMode: "self-hosted-cli" });
    });
    expect(findRow(result.current.groups, "new-1")?.row.name).toBe("New");
    expect(result.current.loadError).toBeNull();
  });

  it("createToken proceeds the same way for a SOURCE-CONTROL provider (mergeCredential's source-control-not-yet-seeded fallback)", async () => {
    const create = vi.fn().mockResolvedValue(sourceControlCredential({ id: "sc-new-1", providerId: "gitlab", label: "New" }));
    const initial = pendingInitialPort({ sourceControl: { create } });
    const { port } = initial;
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    const ref = { kind: "source-control" as const, providerId: "gitlab" };

    act(() => result.current.setAddField(ref, { name: "New", token: "tok" }));
    await act(() => result.current.createToken(ref));

    expect(create).toHaveBeenCalledTimes(1);
    // Settle the OTHER stores first: only this action's merge can supply the new row.
    await act(async () => {
      initial.publish.resolve({ credentials: [], executionMode: "self-hosted-cli" });
      initial.custom.resolve({ credentials: [] });
    });
    await waitFor(() => expect(findRow(result.current.groups, "sc-new-1")?.row.name).toBe("New"));
    expect(findGroup(result.current.groups, ref.kind, ref.providerId)?.addForm).toMatchObject({ saving: false, error: null, name: "", token: "" });
    // The initial server read subsequently agrees with the successful create.
    await act(async () => {
      initial.sourceControl.resolve({ credentials: [await create.mock.results[0]!.value] });
    });
    expect(findRow(result.current.groups, "sc-new-1")?.row.name).toBe("New");
    expect(result.current.loadError).toBeNull();
  });

  it("createCustomCredential proceeds through customCredentialNameTaken's and the custom-store's own not-yet-loaded fallbacks", async () => {
    const create = vi.fn().mockResolvedValue(customCredential({ id: "custom-new", label: "New host" }));
    const initial = pendingInitialPort({ custom: { create } });
    const { port } = initial;
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });

    act(() => result.current.setCustomAddField({ name: "New host", token: "tok", baseUrl: "https://api.example.com" }));
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.createCustomCredential();
    });

    expect(ok).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    // Settle the OTHER stores first: only this action's merge can supply the new row.
    await act(async () => {
      initial.publish.resolve({ credentials: [], executionMode: "self-hosted-cli" });
      initial.sourceControl.resolve({ credentials: [] });
    });
    await waitFor(() => expect(findRow(result.current.groups, "custom-new")?.row.name).toBe("New host"));
    expect(result.current.customAddForm).toMatchObject({ saving: false, error: null, name: "", token: "" });
    // The initial server read subsequently agrees with the successful create.
    await act(async () => {
      initial.custom.resolve({ credentials: [await create.mock.results[0]!.value] });
    });
    expect(findRow(result.current.groups, "custom-new")?.row.name).toBe("New host");
    expect(result.current.loadError).toBeNull();
  });

  it("replaceToken (publish) writes nothing for a row this hook has never loaded, because the earlier edit was dropped instead of drafted", async () => {
    const update = vi.fn().mockResolvedValue(publishCredential({ id: "cred-x", label: "Renamed" }));
    const port = neverResolvingPort({ publish: { update } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    const handBuiltRow: AccessTokenRow = {
      kind: "publish",
      providerId: "netlify",
      id: "cred-x",
      name: "Original",
      rawLabel: "Original",
      isDefault: false,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
    };

    act(() => result.current.setExistingField({ rowId: "cred-x", patch: { name: "Renamed", token: "tok" } }));
    await act(() => result.current.replaceToken(handBuiltRow));

    // Jini JB22 (b13c6660, 2026-11-29): setExistingField now ignores an id with no persisted row —
    // "before the stores arrive there is no metadata to seed; a blank draft would hide the saved
    // name". No draft is created, so replaceToken sees the hand-built row's own unchanged fields,
    // its ready-to-save gate fails, and nothing is written.
    expect(update).not.toHaveBeenCalled();
  });

  it("replaceCustomCredential writes nothing for a custom row this hook has never loaded, because the earlier edit was dropped instead of drafted", async () => {
    const update = vi.fn().mockResolvedValue(customCredential({ id: "custom-x", username: "new-user" }));
    const port = neverResolvingPort({ custom: { update } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    const handBuiltRow: AccessTokenRow = {
      kind: "custom",
      providerId: "custom-x",
      id: "custom-x",
      name: "Custom X",
      rawLabel: "Custom X",
      isDefault: false,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      username: "old-user",
    };

    act(() => result.current.setExistingField({ rowId: "custom-x", patch: { name: "Custom X", username: "new-user" } }));
    await act(() => result.current.replaceToken(handBuiltRow));

    // Jini JB22 (b13c6660, 2026-11-29): setExistingField now ignores an id with no persisted row —
    // "before the stores arrive there is no metadata to seed; a blank draft would hide the saved
    // name". No draft is created, so replaceToken sees the hand-built row's own unchanged fields,
    // its ready-to-save gate fails, and nothing is written.
    expect(update).not.toHaveBeenCalled();
  });
});

describe("useAccessTokens: replaceToken's own not-yet-drafted row shape (existingDrafts[row.id] ?? {...row.username ?? \"\"})", () => {
  it("evaluates row.username's fallback safely for a real row (username always undefined for a non-custom kind), without an API call since nothing changed", async () => {
    const update = vi.fn();
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const target = findRow(result.current.groups, "cred-1")!.row;
    expect(target.username).toBeUndefined();

    await act(() => result.current.replaceToken(target));

    expect(update).not.toHaveBeenCalled();
  });

  it("evaluates row.username's fallback safely for a hand-built row that already carries one — a shape today's UI never produces for a non-custom kind, but the field is not discriminated by kind at the type level, and the code's own comment documents keeping this fallback for a future provider that does", async () => {
    const update = vi.fn();
    const port = fakePort({
      publish: { list: () => Promise.resolve({ credentials: [publishCredential()], executionMode: "self-hosted-cli" }), update },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const rowWithUsername: AccessTokenRow = { ...findRow(result.current.groups, "cred-1")!.row, username: "leftover-value" };

    await expect(act(() => result.current.replaceToken(rowWithUsername))).resolves.toBeUndefined();

    expect(update).not.toHaveBeenCalled();
  });
});

const { listPublishCredentials, listSourceControlCredentials, listCustomCredentials } = vi.hoisted(() => ({
  listPublishCredentials: vi.fn(),
  listSourceControlCredentials: vi.fn(),
  listCustomCredentials: vi.fn(),
}));

// `useWiredAccessTokens` binds `defaultAccessTokensPort` (`access-tokens-dependencies.hooks.ts`),
// which calls straight through to `api.list*Credentials` — mocking just those three keeps every
// other `lib/api` export (`ApiError`, `describeApiError`, ...) real, same convention
// `use-other-credentials.unit.test.tsx`'s own `useWiredOtherCredentials` block establishes.
vi.mock("@/features/security/security-host-ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/security/security-host-ports")>();
  return { ...actual, securityApi: { ...actual.securityApi, listPublishCredentials, listCustomCredentials } };
});
vi.mock("@/features/source-control/source-control-host-ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/source-control/source-control-host-ports")>();
  // Shared credential callbacks must observe the same API object as these spies.
  Object.assign(actual.sourceControlApi, { listSourceControlCredentials });
  return actual;
});

describe("useWiredAccessTokens", () => {
  it("wires the real port and locale — reads settle through the mocked lib/api", async () => {
    listPublishCredentials.mockResolvedValue({ credentials: [publishCredential({ id: "wired-1", label: "Wired" })], executionMode: "self-hosted-cli" });
    listSourceControlCredentials.mockResolvedValue({ credentials: [] });
    listCustomCredentials.mockResolvedValue({ credentials: [] });

    const { result } = renderHook(() => useWiredAccessTokens(), { wrapper });

    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(findRow(result.current.groups, "wired-1")?.name).toBe("Wired");
    // `boundT` (the `t` bound to the real resolved locale) is otherwise never actually CALLED by
    // this happy-path test — nothing here hits an error/duplicate-name copy path — so exercise it
    // directly to prove the binding itself works, not just that it compiles.
    expect(result.current.t("Loading access tokens…")).toBe("Loading access tokens…");
  });
});

describe("useAccessTokens: a saved credential whose provider is not listed (IRON RULE: every saved credential stays visible and revocable)", () => {
  it("keeps a saved publish row for a switched-off host visible, under a fallback group marked unlisted, and it can still be removed", async () => {
    const remove = vi.fn(() => Promise.resolve());
    const lists = [
      { credentials: [publishCredential({ id: "example-host-1", providerId: "example-host", label: "Example prod" })], executionMode: "self-hosted-cli" as const },
      { credentials: [], executionMode: "self-hosted-cli" as const },
    ];
    const port = fakePort({ publish: { list: () => Promise.resolve(lists.shift() ?? lists[0]!), remove } });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const group = findGroup(result.current.groups, "publish", "example-host");
    expect(group?.info.unlisted).toBe(true);
    expect(group?.info.label).toBe("example-host");
    expect(group?.rows.map((r) => r.row.id)).toEqual(["example-host-1"]);
    await act(() => result.current.removeToken(group!.rows[0]!.row));
    expect(remove).toHaveBeenCalledWith({ id: "example-host-1" });
  });

  it("keeps a saved source-control row whose provider is not listed visible, marked unlisted", async () => {
    const port = fakePort({
      sourceControl: { list: () => Promise.resolve({ credentials: [sourceControlCredential({ id: "sc-9", providerId: "sourcehut" as never })] }) },
    });
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port, t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    const group = findGroup(result.current.groups, "source-control", "sourcehut");
    expect(group?.info.unlisted).toBe(true);
    expect(group?.rows.map((r) => r.row.id)).toEqual(["sc-9"]);
  });

  it("marks no listed provider as unlisted", async () => {
    const { result } = renderHook(() => useAccessTokens({ hooks: HOOKS, deps: DEPS, port: fakePort(), t: T, locale: "en" }), { wrapper });
    await waitFor(() => expect(result.current.groups).toBeDefined());
    expect(result.current.groups!.filter((g) => g.info.unlisted)).toEqual([]);
  });
});
