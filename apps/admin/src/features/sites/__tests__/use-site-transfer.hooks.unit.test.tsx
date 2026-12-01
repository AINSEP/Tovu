import { unavailableReason, prefilledLiveAddress, uploadOrExplain } from "../hooks/site-transfer-rules";
import { useImportHistoryPages } from "../hooks/use-site-import-state.hooks";
import { useSiteExportState } from "../hooks/use-site-export-state.hooks";
import { useInvalidate } from "@jini-ai/ui/fetch-query";
import { STATIC_EXPORT_OPTIONS_KEY } from "../hooks/use-static-export-selection.hooks";
import { useStaticExportSelection } from "../hooks/use-static-export-selection.hooks";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { AdminBootScopeContext } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { API_UNREACHABLE_CODE, ApiError } from "@/lib/admin-http/request";
import { resetAssistantDockBus, subscribeToAssistantDockRequests } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { resetAssistantPromptBus, useAssistantPromptRequests } from "@jini-ai/admin/shell/lib/assistant-prompt-bus";
import {
  createFakeSiteTransferPort,
  defaultSiteTransferPort,
  type SiteImport,
  type SiteShare,
  siteShareNotices,
} from "../hooks/site-transfer-dependencies.hooks";
import { liveImportPrompt, validShareLink, validWebsiteAddress } from "../hooks/site-transfer-rules";
import { useSiteExport, useSiteImport } from "../hooks/use-site-transfer.hooks";

/**
 * @file The Export Site / Import Site controllers, driven against `createFakeSiteTransferPort`, plus
 * the live port's request shapes (the upload re-type and the form-encoded owner password are the
 * two places this adapter departs from plain JSON).
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const t = (key: string): string => key;

it("upload failures probe import availability only for the canonical unreachable API error", async () => {
  const file = new File(["PK"], "site.tovu.zip");
  const failures = [
    new Error("File read failed"),
    new ApiError({ status: 413, message: "Archive is too large" }, { code: "PAYLOAD_TOO_LARGE" }),
    // The code alone does not authorize a probe: it must be our transport's ApiError.
    Object.assign(new Error("Other transport failed"), { code: API_UNREACHABLE_CODE }),
    "Upload cancelled",
  ];
  for (const failure of failures) {
    const uploadImportZip = vi.fn(async (_input: { file: Blob }) => { throw failure; });
    const listImports = vi.fn(async () => ({ imports: [] }));
    const port = createFakeSiteTransferPort({ uploadImportZip, listImports });
    await expect(uploadOrExplain({ port, file })).rejects.toBe(failure);
    expect(uploadImportZip).toHaveBeenCalledExactlyOnceWith({ file });
    expect(listImports).not.toHaveBeenCalled();
  }
});

it("an unreachable upload awaits the diagnostic probe and preserves the original failure when the probe succeeds", async () => {
  const file = new File(["PK"], "site.tovu.zip");
  const failure = new ApiError({ status: 0, message: "API connection lost" }, { code: API_UNREACHABLE_CODE });
  let complete!: (reply: { imports: SiteImport[] }) => void;
  const probe = new Promise<{ imports: SiteImport[] }>(resolve => { complete = resolve; });
  const uploadImportZip = vi.fn(async (_input: { file: Blob }) => { throw failure; });
  const listImports = vi.fn(() => probe);
  const port = createFakeSiteTransferPort({ uploadImportZip, listImports });
  let settled = false;
  const result = uploadOrExplain({ port, file }).catch(error => { settled = true; return error; });
  await Promise.resolve();
  // Drain the rejection continuation too: dropping the probe's await must settle too early.
  await Promise.resolve();
  expect(uploadImportZip).toHaveBeenCalledExactlyOnceWith({ file });
  expect(listImports).toHaveBeenCalledExactlyOnceWith({});
  expect(settled).toBe(false);
  complete({ imports: [] });
  expect(await result).toBe(failure);
});

it("discards a late password response when its export is revoked", async () => {
  let reveal!: (value: { password: string }) => void;
  const port = createFakeSiteTransferPort({ savedKeysAccess: async () => ({ isOwner: true }),
    revealSharePassword: () => new Promise(resolve => { reveal = resolve; }), revokeShare: async () => share({ status: "revoked" }) });
  const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
  await waitFor(() => expect(result.current.canManageSavedKeys).toBe(true));
  let pending!: Promise<void>;
  act(() => { pending = result.current.revealPassword({ shareId: "share-1" }); });
  await act(() => result.current.revoke(share()));
  await act(async () => { reveal({ password: "late-password" }); await pending; });
  expect(result.current.revealedPassword).toBeNull();
}, 10000);

it("does not carry a revealed password across authenticated identities", async () => {
  let principalId = "owner-one";
  const port = createFakeSiteTransferPort({ savedKeysAccess: async () => ({ isOwner: true }), revealSharePassword: async () => ({ password: "private-password" }) });
  const { result, rerender } = renderHook(() => useSiteExport({ port, t }), {
    wrapper: ({ children }) => <FetchQueryProvider><AdminBootScopeContext.Provider value={{ principalId, checking: false }}>{children}</AdminBootScopeContext.Provider></FetchQueryProvider>,
  });
  await waitFor(() => expect(result.current.canManageSavedKeys).toBe(true));
  await act(() => result.current.revealPassword({ shareId: "share-1" }));
  expect(result.current.revealedPassword?.password).toBe("private-password");
  principalId = "owner-two";
  rerender();
  await waitFor(() => expect(result.current.canManageSavedKeys).toBe(true));
  expect(result.current.revealedPassword).toBeNull();
}, 10000);

it("retains older export scope notes", () => {
  const notes = ["Published content only."];
  expect(siteShareNotices({ share: { ...share(), notes } })).toEqual(notes);
});

it("keeps scope notes alongside new omission notices without duplicates", () => {
  expect(siteShareNotices({ share: { ...share(), notes: ["Published content only."], notices: ["Left out posts.content row 123.", "Published content only."] } }))
    .toEqual(["Published content only.", "Left out posts.content row 123."]);
});

function share(overrides: Partial<SiteShare> = {}): SiteShare {
  return {
    shareId: "share-1",
    file: "mingjie-2026-10-18.tovu.zip",
    bytes: 2048,
    url: "https://example.com/s/abc",
    status: "active",
    createdAt: "2026-10-18T10:00:00.000Z",
    downloadUrl: "/api/admin/v1/workspaces/w/site-shares/share-1/download",
    ...overrides,
  };
}

function siteImport(overrides: Partial<SiteImport> = {}): SiteImport {
  return { importId: "import-1", source: { url: "https://example.com/s/abc" }, newSiteName: "mingjie-copy", state: "needs-owner", createdAt: "2026-10-18T11:00:00.000Z", ...overrides };
}

afterEach(() => {
  resetAssistantPromptBus();
  resetAssistantDockBus();
  vi.unstubAllGlobals();
});

describe("site transfer port", () => {
  it("the fake rejects every write it was not given", async () => {
    const port = createFakeSiteTransferPort();
    await expect(port.createShare({})).rejects.toThrow("createShare was not expected");
    await expect(port.revokeShare({ shareId: "x" })).rejects.toThrow("revokeShare was not expected");
    await expect(port.uploadImportZip({ file: new Blob() })).rejects.toThrow("uploadImportZip was not expected");
    await expect(port.startImport({ url: "https://example.com" })).rejects.toThrow("startImport was not expected");
    await expect(port.completeImportOwner({ importId: "i", adminPassword: "p" })).rejects.toThrow("completeImportOwner was not expected");
    await expect(port.listShares()).resolves.toEqual({ shares: [] });
    await expect(port.listImports({})).resolves.toEqual({ imports: [] });
  });

  const base = "/api/admin/v1/workspaces/workspace-local";
  it.each([
    { name: "listShares", run: () => defaultSiteTransferPort.listShares(), path: "/site-shares", method: "GET", contentType: undefined, body: undefined },
    { name: "createShare", run: () => defaultSiteTransferPort.createShare({}), path: "/site-shares", method: "POST", contentType: undefined, body: "{}" },
    { name: "createShare poll", run: () => defaultSiteTransferPort.createShare({ jobId: "job-1" }), path: "/site-shares", method: "POST", contentType: undefined, body: JSON.stringify({ jobId: "job-1" }) },
    { name: "revokeShare", run: () => defaultSiteTransferPort.revokeShare({ shareId: "a/b" }), path: "/site-shares/a%2Fb", method: "DELETE", contentType: undefined, body: undefined },
    { name: "listImports", run: () => defaultSiteTransferPort.listImports({}), path: "/site-imports", method: "GET", contentType: undefined, body: undefined },
    { name: "staticExportOptions", run: () => defaultSiteTransferPort.staticExportOptions({}), path: "/site-shares/static/options", method: "GET", contentType: undefined, body: undefined },
    { name: "startSelectedStaticShare", run: () => defaultSiteTransferPort.createStaticShare({ themeIds: ["poster", "editorial"] }), path: "/site-shares/static", method: "POST", contentType: undefined, body: JSON.stringify({ themeIds: ["poster", "editorial"] }) },
    { name: "createStaticShare", run: () => defaultSiteTransferPort.createStaticShare({}), path: "/site-shares/static", method: "POST", contentType: undefined, body: JSON.stringify({}) },
    { name: "pollStaticShare", run: () => defaultSiteTransferPort.createStaticShare({ jobId: "static-job" }), path: "/site-shares/static", method: "POST", contentType: undefined, body: JSON.stringify({ jobId: "static-job" }) },
    { name: "startImport", run: () => defaultSiteTransferPort.startImport({ url: "https://example.com/s/abc" }), path: "/site-imports", method: "POST", contentType: undefined, body: JSON.stringify({ url: "https://example.com/s/abc" }) },
    { name: "uploadImportZip", run: () => defaultSiteTransferPort.uploadImportZip({ file: new Blob(["PK"], { type: "application/x-zip-compressed" }) }), path: "/site-imports/uploads", method: "POST", contentType: "application/zip", body: "PK" },
    { name: "completeImportOwner", run: () => defaultSiteTransferPort.completeImportOwner({ importId: "import-1", adminPassword: "a b&c" }), path: "/site-imports/import-1/owner", method: "POST", contentType: "application/x-www-form-urlencoded", body: "adminPassword=a+b%26c" },
  ])("the live $name binding sends the route's request shape", async ({ run, path, method, contentType, body }) => {
    const seen: Array<{ url: string; method: string; contentType: string | undefined; body: string | undefined }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const raw = init?.body;
      seen.push({ url, method: init?.method ?? "GET", contentType: headers.get("Content-Type") ?? undefined, body: raw instanceof Blob ? await raw.text() : (raw as string | undefined) });
      // The imports GET is validated as a page, so the stub answers in that shape too.
      return Response.json({ ok: true, imports: [] });
    });
    await run();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${base}${path}`);
    expect(seen[0]!.method).toBe(method);
    expect(seen[0]!.body).toBe(body);
    if (contentType) expect(seen[0]!.contentType).toBe(contentType);
  });

  it("the download href is the share's admin zip route", () => {
    expect(defaultSiteTransferPort.shareDownloadHref({ share: share({ shareId: "s 1" }) })).toBe("/api/admin/v1/workspaces/workspace-local/site-shares/s%201/download");
  });

  it.each(["site-static-2026-10-30-1015.zip", "site.tovu.zip"])("downloads with the supplied filename %s", file => {
    let download: { name: string; href: string; attached: boolean } | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      download = { name: this.download, href: this.getAttribute("href")!, attached: document.body.contains(this) };
    });
    try {
      defaultSiteTransferPort.downloadShare({ share: share({ file }) });
      expect(download).toEqual({ name: file, href: "/api/admin/v1/workspaces/workspace-local/site-shares/share-1/download", attached: true });
      expect(document.querySelector(`a[download="${file}"]`)).toBeNull();
    } finally { click.mockRestore(); }
  });
});

describe("useSiteExport", () => {
  it("shows a flat server refusal through the live export port", async () => {
    const message = "Share refused: 'targets/cloudflare-pages.mjs' contains credential-shaped content. <plain text>";
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ code: "SECRET_IN_CONTENT", message }, { status: 400 })
        : Response.json({ shares: [] }));
    const { result } = renderHook(() => useSiteExport({ port: defaultSiteTransferPort, t }), { wrapper });
    await act(() => result.current.exportSite());
    expect(result.current.exportError).toBe(message);
    expect(result.current.exporting).toBe(false);
    await expect(defaultSiteTransferPort.createShare({})).rejects.toMatchObject({
      status: 400, code: "SECRET_IN_CONTENT", message,
    });
  });
  it("StrictMode exposes a 400 refusal and clears the exporting spinner", async () => {
    let rejectExport!: (error: Error) => void;
    const port = createFakeSiteTransferPort({ createShare: () => new Promise((_, reject) => { rejectExport = reject; }) });
    // Root-level strict mode replays effects; a nested <StrictMode> wrapper does not in tests.
    const { result } = renderHook(() => useSiteExport({ port, t }), {
      wrapper: ({ children }) => <FetchQueryProvider>{children}</FetchQueryProvider>,
      reactStrictMode: true,
    });
    let pending!: Promise<void>;
    act(() => { pending = result.current.exportSite(); });
    expect(result.current.exporting).toBe(true);
    await act(async () => {
      rejectExport(new ApiError({ message: "Cannot share unsupported nonempty table 'p_unknown__data'.", status: 400 }, { code: "UNSUPPORTED_DATA" }));
      await pending;
    });
    expect(result.current.exportError).toContain("p_unknown__data");
    expect(result.current.exporting).toBe(false);
  });

  it("polls with the job id until a finished share returns, then refreshes the list", async () => {
    const calls: Array<{ jobId?: string }> = [];
    let listed: SiteShare[] = [];
    const port = createFakeSiteTransferPort({
      listShares: async () => ({ shares: listed }),
      createShare: async (input, _options = {}) => {
        calls.push(input);
        if (calls.length < 3) return { jobId: "job-1", phase: "packing" };
        listed = [share()];
        return share();
      },
    });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.shares).toEqual([]));
    await act(() => result.current.exportSite());
    expect(calls).toEqual([{}, { jobId: "job-1" }, { jobId: "job-1" }]);
    expect(result.current.exporting).toBe(false);
    expect(result.current.exportError).toBeNull();
    await waitFor(() => expect(result.current.shares).toEqual([share()]));
  });

  it("shows the server's message when an export fails", async () => {
    const port = createFakeSiteTransferPort({ createShare: async () => { throw new ApiError({ message: "No storage configured.", status: 400 }, { code: "UNAVAILABLE" }); } });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await act(() => result.current.exportSite());
    expect(result.current.exportError).toBe("No storage configured.");
    expect(result.current.exporting).toBe(false);
  });

  it("ignores a second press while an export runs", async () => {
    let release: (value: SiteShare) => void = () => {};
    const createShare = vi.fn(() => new Promise<SiteShare>((resolve) => { release = resolve; }));
    const port = createFakeSiteTransferPort({ createShare });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    let first: Promise<void> = Promise.resolve();
    act(() => { first = result.current.exportSite(); });
    await waitFor(() => expect(result.current.exporting).toBe(true));
    await act(() => result.current.exportSite());
    expect(createShare).toHaveBeenCalledTimes(1);
    await act(async () => { release(share()); await first; });
    expect(result.current.exporting).toBe(false);
  });

  it("gives up with a 'taking too long' message when the export never finishes", async () => {
    const createShare = vi.fn(async () => ({ jobId: "job-1", phase: "packing" }));
    const port = createFakeSiteTransferPort({ createShare });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await act(() => result.current.exportSite());
    expect(result.current.exportError).toBe("The export is taking too long. Try again later.");
    expect(result.current.exporting).toBe(false);
    expect(createShare.mock.calls.length).toBeGreaterThan(1);
  });

  it("drops an export failure that lands after unmount", async () => {
    let fail: (error: Error) => void = () => {};
    const createShare = vi.fn(() => new Promise<SiteShare>((_resolve, reject) => { fail = reject; }));
    const port = createFakeSiteTransferPort({ createShare });
    const { result, unmount } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.exportSite(); });
    const exporting = result.current;
    unmount();
    await act(async () => { fail(new Error("packing failed")); await pending; });
    expect(exporting.exportError).toBeNull();
    expect(createShare).toHaveBeenCalledTimes(1);
  });

  it("ignores a second revoke while one is in flight", async () => {
    let release: (value: SiteShare) => void = () => {};
    const revokeShare = vi.fn(() => new Promise<SiteShare>((resolve) => { release = resolve; }));
    const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [share()] }), revokeShare });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.shares).toHaveLength(1));
    let first: Promise<void> = Promise.resolve();
    act(() => { first = result.current.revoke(share()); });
    await waitFor(() => expect(result.current.revokingId).toBe("share-1"));
    await act(() => result.current.revoke(share({ shareId: "share-2" })));
    expect(revokeShare).toHaveBeenCalledTimes(1);
    await act(async () => { release(share({ status: "revoked" })); await first; });
    expect(result.current.revokingId).toBeNull();
  });

  it("revokes one share and reports a failure", async () => {
    const revokeShare = vi.fn(async () => share({ status: "revoked" }));
    const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [share()] }), revokeShare });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.shares).toHaveLength(1));
    await act(() => result.current.revoke(share()));
    expect(revokeShare).toHaveBeenCalledWith({ shareId: "share-1" });
    expect(result.current.revokingId).toBeNull();

    revokeShare.mockRejectedValueOnce(new ApiError({ message: "", status: 500 }));
    await act(() => result.current.revoke(share()));
    expect(result.current.exportError).toBe("Revoke failed.");
  });

  it("copies an active link and marks it copied; a zip-only share copies nothing", async () => {
    const writeText = vi.fn(async () => {});
    const port = createFakeSiteTransferPort();
    const { result } = renderHook(() => useSiteExport({ port, t }, { clipboard: { writeText } }), { wrapper });
    await act(() => result.current.copyLink(share({ url: null })));
    expect(writeText).not.toHaveBeenCalled();
    await act(() => result.current.copyLink(share()));
    expect(writeText).toHaveBeenCalledWith("https://example.com/s/abc");
    expect(result.current.copiedId).toBe("share-1");
  });

  it("copies nothing on a host with no navigator (SSR) when no clipboard is injected", async () => {
    const port = createFakeSiteTransferPort();
    vi.stubGlobal("navigator", undefined);
    try {
      const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
      await act(() => result.current.copyLink(share()));
      expect(result.current.copiedId).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is zip-only when the newest export has no link", async () => {
    const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [share({ url: null }), share({ shareId: "old" })] }) });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.zipOnly).toBe(true));
    expect(result.current.downloadHref({ share: share() })).toBe("/download/share-1");
  });

  it("is not zip-only with no exports, and names a list failure", async () => {
    const port = createFakeSiteTransferPort({ listShares: async () => { throw new ApiError({ message: "", status: 500 }); } });
    const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.listError).toBe("Couldn't load exports."));
    expect(result.current.zipOnly).toBe(false);
  });
});

describe("share link and website address rules", () => {
  it.each([
    "https://user@example.com/s/abc",
    "https://:password@example.com/s/abc",
  ])("rejects a share URL with only one user-info field: %s", link => {
    expect(validShareLink({ link })).toBe(false);
    expect(validShareLink({ link: "https://example.com/s/abc" })).toBe(true);
  });

  it.each([
    ["https://example.com/s/abc", true],
    ["  https://example.com/s/abc  ", true],
    ["http://example.com/s/abc", false],
    ["https://user:pw@example.com/s", false],
    ["https://example.com/s#frag", false],
    ["not a link", false],
    ["", false],
  ])("validShareLink(%j) is %s", (link, expected) => {
    expect(validShareLink({ link: link })).toBe(expected);
  });

  it.each([
    ["https://example.com", true],
    ["http://example.com", true],
    ["javascript:alert(1)", false],
    ["file:///etc/passwd", false],
    ["example.com", false],
  ])("validWebsiteAddress(%j) is %s", (address, expected) => {
    expect(validWebsiteAddress({ address: address })).toBe(expected);
  });

  it("drafts a request naming the trimmed address and the site-import plugin", () => {
    expect(liveImportPrompt({ address: "  https://example.com " })).toBe("Import the live website at https://example.com into this site with the site-import agent plugin.");
  });
});

it("copies a credential-gated link only after that export has been acknowledged", async () => {
  const gated = share({ needsAcknowledgement: true, credentialWarnings: [{ path: "media/private.txt", kind: "API key" }] });
  const writeText = vi.fn(async (_text: string) => {});
  const acknowledgeShare = vi.fn(async ({ shareId }: { shareId: string }) => {
    if (shareId !== "share-1") throw new Error("Unexpected acknowledgement target");
    return { ...gated, needsAcknowledgement: false };
  });
  const port = createFakeSiteTransferPort({ listShares: async () => ({ shares: [gated] }), acknowledgeShare });
  const { result } = renderHook(() => useSiteExport({ port, t }, { clipboard: { writeText } }), { wrapper });
  await waitFor(() => expect(result.current.shares).toEqual([gated]));

  await act(async () => result.current.copyLink(gated));
  expect(writeText).not.toHaveBeenCalled();
  expect(result.current.copiedId).toBeNull();

  await act(async () => result.current.acknowledge(gated));
  expect(acknowledgeShare).toHaveBeenCalledExactlyOnceWith({ shareId: "share-1" });
  expect(result.current.credentialGate(gated)).toBeNull();
  await act(async () => result.current.copyLink(gated));
  expect(writeText).toHaveBeenCalledExactlyOnceWith("https://example.com/s/abc");
  expect(result.current.copiedId).toBe("share-1");
});

it("refuses a static export with no selected themes and exports after a theme is selected", async () => {
  const exported = share({ shareId: "static-47", file: "selected-static.zip", url: null });
  const createStaticShare = vi.fn(async () => exported);
  const downloadShare = vi.fn();
  const port = createFakeSiteTransferPort({
    staticExportOptions: async () => ({ activeThemeId: "poster", themes: [{ themeId: "poster", name: "Poster" }] }),
    createStaticShare, downloadShare,
  });
  const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
  await waitFor(() => expect(result.current.staticExportReady).toBe(true));
  act(() => result.current.selectAllStaticThemes({ checked: false }));
  expect(result.current.selectedThemeIds).toEqual([]);
  expect(result.current.staticExportReady).toBe(false);
  await act(async () => result.current.exportStaticSite());
  expect(createStaticShare).not.toHaveBeenCalled();
  expect(downloadShare).not.toHaveBeenCalled();
  expect(result.current.exportingStatic).toBe(false);

  act(() => result.current.toggleStaticTheme({ themeId: "poster" }));
  await act(async () => result.current.exportStaticSite());
  expect(createStaticShare).toHaveBeenCalledExactlyOnceWith({ themeIds: ["poster"] });
  expect(downloadShare).toHaveBeenCalledExactlyOnceWith({ share: exported });
  expect(result.current.exportingStatic).toBe(false);
  expect(result.current.exportError).toBeNull();
});

describe("useSiteImport", () => {
  it("imports by share link, then sets the new owner's password", async () => {
    const startImport = vi.fn(async () => siteImport());
    const completeImportOwner = vi.fn(async () => siteImport({ state: "ready", adminUrl: "https://localhost:3000/admin" }));
    const port = createFakeSiteTransferPort({ startImport, completeImportOwner });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });

    act(() => result.current.setLink({ next: " https://example.com/s/abc " }));
    expect(result.current.canImport).toBe(true);
    await act(() => result.current.startImport());
    expect(startImport).toHaveBeenCalledWith({ url: "https://example.com/s/abc" });
    expect(result.current.current?.state).toBe("needs-owner");
    expect(result.current.link).toBe("");

    act(() => { result.current.setPassword("s3cret"); result.current.setConfirm("other"); });
    expect(result.current.passwordProblem).toBe("The passwords don't match.");
    await act(() => result.current.completeOwner());
    expect(completeImportOwner).not.toHaveBeenCalled();

    act(() => result.current.setConfirm("s3cret"));
    expect(result.current.passwordProblem).toBeNull();
    await act(() => result.current.completeOwner());
    expect(completeImportOwner).toHaveBeenCalledWith({ importId: "import-1", adminPassword: "s3cret" });
    expect(result.current.current?.state).toBe("ready");
    expect(result.current.password).toBe("");
    expect(result.current.confirm).toBe("");
  });

  it("uploads a picked .zip first, then imports by its upload id", async () => {
    const uploadImportZip = vi.fn(async () => ({ uploadId: "upload-1" }));
    const startImport = vi.fn(async () => siteImport({ source: { uploadId: "upload-1" } }));
    const port = createFakeSiteTransferPort({ uploadImportZip, startImport });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    const zip = new File(["PK"], "mingjie.tovu.zip", { type: "application/zip" });

    act(() => result.current.setLink({ next: "https://example.com/s/abc" }));
    act(() => result.current.chooseFiles({ files: [zip] }));
    expect(result.current.file).toBe(zip);
    expect(result.current.link).toBe("");
    await act(() => result.current.startImport());
    expect(uploadImportZip).toHaveBeenCalledWith({ file: zip });
    expect(startImport).toHaveBeenCalledWith({ uploadId: "upload-1" });
    expect(result.current.file).toBeNull();
  });

  it("refuses a file that is not a .zip, and typing a link clears a chosen file", () => {
    const port = createFakeSiteTransferPort();
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    act(() => result.current.chooseFiles({ files: [new File(["x"], "notes.pdf")] }));
    expect(result.current.file).toBeNull();
    expect(result.current.importError).toBe("Choose a .tovu.zip file.");
    act(() => result.current.chooseFiles({ files: [] }));
    expect(result.current.file).toBeNull();

    act(() => result.current.chooseFiles({ files: [new File(["PK"], "a.ZIP")] }));
    expect(result.current.importError).toBeNull();
    act(() => result.current.setLink({ next: "https://example.com/s/abc" }));
    expect(result.current.file).toBeNull();
    act(() => result.current.chooseFiles({ files: [new File(["PK"], "a.zip")] }));
    act(() => result.current.clearFile());
    expect(result.current.file).toBeNull();
    expect(result.current.canImport).toBe(false);
  });

  it("clearing the link keeps a chosen file, and a second import press while one runs is ignored", async () => {
    let release: (value: SiteImport) => void = () => {};
    const startImport = vi.fn(() => new Promise<SiteImport>((resolve) => { release = resolve; }));
    const port = createFakeSiteTransferPort({ startImport });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    act(() => result.current.chooseFiles({ files: [new File(["PK"], "site.tovu.zip")] }));
    act(() => result.current.setLink({ next: "" }));
    expect(result.current.file?.name).toBe("site.tovu.zip");
    act(() => result.current.setLink({ next: "https://example.com/s/abc" }));
    let first: Promise<void> = Promise.resolve();
    act(() => { first = result.current.startImport(); });
    await waitFor(() => expect(result.current.importing).toBe(true));
    await act(() => result.current.startImport());
    expect(startImport).toHaveBeenCalledTimes(1);
    await act(async () => { release(siteImport()); await first; });
    expect(result.current.importing).toBe(false);
  });

  it("refuses a link that is not https, without calling the server", async () => {
    const port = createFakeSiteTransferPort();
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    act(() => result.current.setLink({ next: "http://example.com/s/abc" }));
    await act(() => result.current.startImport());
    expect(result.current.importError).toBe("Paste an https:// share link.");
    expect(result.current.current).toBeNull();
  });

  it("says no site changed when the import fails, keeping the source to retry", async () => {
    const port = createFakeSiteTransferPort({ startImport: async () => { throw new ApiError({ message: "", status: 500 }); } });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    act(() => result.current.setLink({ next: "https://example.com/s/abc" }));
    await act(() => result.current.startImport());
    expect(result.current.importError).toBe("Import failed. No site was changed.");
    expect(result.current.importing).toBe(false);
    expect(result.current.link).toBe("https://example.com/s/abc");
  });

  it("names an owner-step failure and keeps the import open", async () => {
    const port = createFakeSiteTransferPort({
      listImports: async () => ({ imports: [siteImport()] }),
      completeImportOwner: async () => { throw new ApiError({ message: "", status: 500 }); },
    });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.imports).toHaveLength(1));
    act(() => result.current.resume({ item: result.current.imports![0]! }));
    act(() => { result.current.setPassword("pw"); result.current.setConfirm("pw"); });
    await act(() => result.current.completeOwner());
    expect(result.current.ownerError).toBe("Couldn't create the site.");
    expect(result.current.current?.importId).toBe("import-1");
    expect(result.current.settingOwner).toBe(false);
  });

  it("names a list failure", async () => {
    const port = createFakeSiteTransferPort({ listImports: async () => { throw new ApiError({ message: "", status: 500 }); } });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.listError).toBe("Couldn't load imports."));
  });

  it("an unavailable import shows the server's reason, not a list failure, and uploads nothing", async () => {
    const reason = "Import requires local site creation and a configured sites home.";
    const uploadImportZip = vi.fn(async () => ({ uploadId: "never" }));
    const port = createFakeSiteTransferPort({ uploadImportZip, listImports: async () => { throw new ApiError({ message: reason, status: 503 }, { code: "UNAVAILABLE" }); } });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.importError).toBe(reason));
    expect(result.current.listError).toBeNull();
    expect(result.current.imports).toEqual([]);
    act(() => result.current.chooseFiles({ files: [new File(["PK"], "site.tovu.zip")] }));
    expect(result.current.canImport).toBe(false);
    await act(() => result.current.startImport());
    expect(uploadImportZip).not.toHaveBeenCalled();
  });

  it("refuses a zip over the 300 MB cap before uploading it", async () => {
    const uploadImportZip = vi.fn(async () => ({ uploadId: "never" }));
    const { result } = renderHook(() => useSiteImport({ port: createFakeSiteTransferPort({ uploadImportZip }), t }), { wrapper });
    const huge = new File(["PK"], "huge.tovu.zip");
    Object.defineProperty(huge, "size", { value: 300 * 1024 * 1024 + 1 });
    act(() => result.current.chooseFiles({ files: [huge] }));
    await act(() => result.current.startImport());
    expect(uploadImportZip).not.toHaveBeenCalled();
    expect(result.current.importError).toBe("This zip is over the 300 MB limit.");
  });

  it("a dropped upload asks the server why, so its refusal replaces 'cannot reach the API'", async () => {
    let listCalls = 0;
    const port = createFakeSiteTransferPort({
      listImports: async () => { if (listCalls++ === 0) return { imports: [] }; throw new ApiError({ message: "Another ZIP upload is running.", status: 409 }, { code: "BUSY" }); },
      uploadImportZip: async () => { throw new ApiError({ message: "cannot reach the Tovu API — is the server running?", status: 0 }, { code: API_UNREACHABLE_CODE }); },
    });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    await waitFor(() => expect(result.current.imports).toEqual([]));
    act(() => result.current.chooseFiles({ files: [new File(["PK"], "site.tovu.zip")] }));
    await act(() => result.current.startImport());
    expect(result.current.importError).toBe("Another ZIP upload is running.");
  });

  it("a dropped upload keeps its own error when the server answers fine", async () => {
    const port = createFakeSiteTransferPort({
      uploadImportZip: async () => { throw new ApiError({ message: "cannot reach the Tovu API — is the server running?", status: 0 }, { code: API_UNREACHABLE_CODE }); },
    });
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
    act(() => result.current.chooseFiles({ files: [new File(["PK"], "site.tovu.zip")] }));
    await act(() => result.current.startImport());
    expect(result.current.importError).toBe("cannot reach the Tovu API — is the server running?");
  });

  it("hands a valid live website to the assistant as a draft and opens the dock", () => {
    const dockRequests: boolean[] = [];
    const unsubscribe = subscribeToAssistantDockRequests({ listener: (open) => dockRequests.push(open) });
    const insertText = vi.fn();
    const handle = { current: { insertText } } as unknown as React.RefObject<never>;
    renderHook(() => useAssistantPromptRequests(handle));
    const port = createFakeSiteTransferPort();
    const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });

    act(() => result.current.setLiveAddress("javascript:alert(1)"));
    expect(result.current.liveAddressValid).toBe(false);
    act(() => result.current.startLiveImport());
    expect(insertText).not.toHaveBeenCalled();

    act(() => result.current.setLiveAddress("https://example.com"));
    expect(result.current.liveAddressValid).toBe(true);
    act(() => result.current.startLiveImport());
    expect(insertText).toHaveBeenCalledWith(liveImportPrompt({ address: "https://example.com" }));
    expect(dockRequests).toEqual([true]);
    unsubscribe();
  });

  it("knows whether this page is the new site a live import was made for (its address came in the URL)", () => {
    const port = createFakeSiteTransferPort();
    expect(renderHook(() => useSiteImport({ port, t }), { wrapper }).result.current.arrivedForImport).toBe(false);
    window.history.replaceState(null, "", "/admin/import-export?tab=import&liveImport=https%3A%2F%2Fexample.com");
    try {
      const { result } = renderHook(() => useSiteImport({ port, t }), { wrapper });
      expect(result.current.arrivedForImport).toBe(true);
      expect(result.current.liveAddress).toBe("https://example.com");
    } finally {
      window.history.replaceState(null, "", "/");
    }
    window.history.replaceState(null, "", "/admin/import-export?tab=import&liveImport=javascript%3Aalert(1)");
    try {
      expect(renderHook(() => useSiteImport({ port, t }), { wrapper }).result.current.arrivedForImport).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});


it("static selection preserves toggle order and sends IDs only on start", async () => {
  const themes = [{ themeId: "a", name: "a" }, { themeId: "b", name: "b" }, { themeId: "c", name: "c" }];
  const port = createFakeSiteTransferPort({ staticExportOptions: async () => ({ activeThemeId: "a", themes }),
    createStaticShare: vi.fn().mockResolvedValueOnce({ jobId: "static-job", phase: "preparing" }).mockResolvedValueOnce(share()), downloadShare: vi.fn() });
  const { result } = renderHook(() => useSiteExport({ port, t }), { wrapper });
  await waitFor(() => expect(result.current.selectedThemeIds).toEqual(["a"]));
  act(() => { result.current.toggleStaticTheme({ themeId: "a" }); result.current.toggleStaticTheme({ themeId: "c" }); result.current.toggleStaticTheme({ themeId: "b" }); });
  expect(result.current.selectedThemeIds).toEqual(["c", "b"]);
  await act(async () => result.current.exportStaticSite());
  expect(port.createStaticShare).toHaveBeenNthCalledWith(1, { themeIds: ["c", "b"] });
  expect(port.createStaticShare).toHaveBeenNthCalledWith(2, { jobId: "static-job" });
});


it("roster refresh prunes removed IDs without rechecking the active theme or clearing deliberate choices", async () => {
  let options = { activeThemeId: "a", themes: [{ themeId: "a", name: "a" }, { themeId: "b", name: "b" }, { themeId: "c", name: "c" }] };
  const port = createFakeSiteTransferPort({ staticExportOptions: async () => options });
  const { result } = renderHook(() => ({ controller: useSiteExport({ port, t }), invalidate: useInvalidate() }), { wrapper });
  await waitFor(() => expect(result.current.controller.selectedThemeIds).toEqual(["a"]));
  act(() => { result.current.controller.toggleStaticTheme({ themeId: "a" }); result.current.controller.toggleStaticTheme({ themeId: "c" }); result.current.controller.toggleStaticTheme({ themeId: "b" }); });
  options = { activeThemeId: "a", themes: [{ themeId: "a", name: "a" }, { themeId: "b", name: "b" }] };
  act(() => result.current.invalidate({ key: [...STATIC_EXPORT_OPTIONS_KEY] }));
  await waitFor(() => expect(result.current.controller.selectedThemeIds).toEqual(["b"]));
  act(() => result.current.controller.toggleStaticTheme({ themeId: "b" }));
  options = { ...options, activeThemeId: "b", themes: [...options.themes, { themeId: "d", name: "d" }] };
  act(() => result.current.invalidate({ key: [...STATIC_EXPORT_OPTIONS_KEY] }));
  await waitFor(() => expect(result.current.controller.staticThemes).toHaveLength(3));
  expect(result.current.controller.selectedThemeIds).toEqual([]);
});


it("isolates export and import history when the signed-in principal changes", async () => {
  let principalId = "first-owner";
  const port = createFakeSiteTransferPort({
    listShares: async () => ({ shares: [share({ shareId: principalId })] }),
    listImports: async () => ({ imports: [{ importId: principalId, source: { uploadId: "upload" }, newSiteName: null, state: "needs-owner", createdAt: "now" }] }),
  });
  const { result, rerender } = renderHook(() => ({ exports: useSiteExport({ port, t }), imports: useSiteImport({ port, t }) }), {
    wrapper: ({ children }) => <FetchQueryProvider><AdminBootScopeContext.Provider value={{ principalId, checking: false }}>{children}</AdminBootScopeContext.Provider></FetchQueryProvider>,
  });
  await waitFor(() => expect(result.current.exports.shares?.[0]?.shareId).toBe("first-owner"));
  await waitFor(() => expect(result.current.imports.imports?.[0]?.importId).toBe("first-owner"));
  principalId = "second-owner";
  rerender();
  expect(result.current.exports.shares?.some(row => row.shareId === "first-owner")).toBeFalsy();
  expect(result.current.imports.imports?.some(row => row.importId === "first-owner")).toBeFalsy();
  await waitFor(() => expect(result.current.exports.shares?.[0]?.shareId).toBe("second-owner"));
  await waitFor(() => expect(result.current.imports.imports?.[0]?.importId).toBe("second-owner"));
}, 10000);


it("load more cannot append a stale page after refresh or principal change", async () => {
  let finish!: (page: { imports: SiteImport[] }) => void;
  const listImports = vi.fn(() => new Promise<{ imports: SiteImport[] }>(resolve => { finish = resolve; }));
  const onReset = vi.fn();
  const firstPage = { imports: [siteImport({ importId: "first" })], nextCursor: "cursor" };
  const { result, rerender } = renderHook(({ scopeKey, firstPage }) => useImportHistoryPages({ scopeKey, firstPage, listImports, onReset, t }), { initialProps: { scopeKey: "one", firstPage } });
  let pending!: Promise<void>;
  act(() => { pending = result.current.loadMore({}); });
  act(() => { void result.current.loadMore({}); });
  expect(listImports).toHaveBeenCalledTimes(1);
  act(() => result.current.reset({}));
  await act(async () => { finish({ imports: [siteImport({ importId: "late" })] }); await pending; });
  expect(result.current.imports?.map(row => row.importId)).toEqual(["first"]);
  act(() => { pending = result.current.loadMore({}); });
  rerender({ scopeKey: "two", firstPage: { imports: [siteImport({ importId: "second" })], nextCursor: "cursor" } });
  await act(async () => { finish({ imports: [siteImport({ importId: "private-one" })] }); await pending; });
  expect(result.current.imports?.map(row => row.importId)).toEqual(["second"]);
});

it("pages dedupe in order, keep rows on failure and reset an invalid cursor", async () => {
  let failure: unknown;
  const onReset = vi.fn();
  const firstPage = { imports: [siteImport({ importId: "first" })], nextCursor: "cursor" };
  const listImports = vi.fn(async () => { if (failure) throw failure; return { imports: [siteImport({ importId: "first" }), siteImport({ importId: "second" })], nextCursor: "next" }; });
  const { result } = renderHook(() => useImportHistoryPages({ scopeKey: "owner", firstPage, listImports, onReset, t }));
  await act(() => result.current.loadMore({}));
  expect(listImports).toHaveBeenCalledWith({ cursor: "cursor" }, {});
  expect(result.current.imports?.map(row => row.importId)).toEqual(["first", "second"]);
  failure = new ApiError({ status: 500, message: "Retry later" });
  await act(() => result.current.loadMore({}));
  expect(result.current.imports).toHaveLength(2);
  expect(result.current.moreError).toContain("Retry later");
  failure = new ApiError({ status: 400, message: "Invalid cursor" }, { code: "INVALID_CURSOR" });
  await act(() => result.current.loadMore({}));
  expect(result.current.imports).toHaveLength(1);
  expect(onReset).toHaveBeenCalledTimes(1);
  expect(result.current.moreError).toBe("This list of imports changed. Reload it to see the newest imports.");
});

it("transports the import cursor as a query string", async () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ imports: [] }), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  await defaultSiteTransferPort.listImports({ cursor: "abc_-" });
  expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/site-imports?cursor=abc_-");
});

it("keeps the export id scoped to the password reveal POST", async () => {
  const endpoint = "/api/admin/v1/workspaces/workspace-local/site-shares/share%2F7/password";
  const reveal = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== endpoint || init?.method !== "POST") {
      return Response.json({ error: "Unexpected reveal request" }, { status: 404 });
    }
    return Response.json({ password: "example-only" });
  });
  vi.stubGlobal("fetch", reveal);
  await expect(defaultSiteTransferPort.revealSharePassword({ shareId: "share/7" })).resolves.toEqual({ password: "example-only" });
  expect(reveal).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(reveal.mock.calls[0]?.[1]?.body))).toEqual({});
});

it("refuses an unexpected implicit download in the fake transfer port", () => {
  expect(() => createFakeSiteTransferPort().downloadShare({ share: share() })).toThrow(/^downloadShare was not expected$/);
});

it("keeps only a usable 503 explanation for an unavailable import", () => {
  const message = "Imports are paused for maintenance.";
  expect(unavailableReason({ error: new ApiError({ message, status: 503 }) })).toBe(message);
  expect(unavailableReason({ error: new ApiError({ message: "", status: 503 }) })).toBeNull();
  expect(unavailableReason({ error: new ApiError({ message, status: 409 }) })).toBeNull();
  expect(unavailableReason({ error: new Error(message) })).toBeNull();
});

it("does not prefill a non-website URL from the Import hand-off", () => {
  const previous = window.location.href;
  try {
    window.history.replaceState(null, "", "/admin/import-export?tab=import&liveImport=file%3A%2F%2F%2Fnotes.html");
    expect(prefilledLiveAddress()).toBe("");
    window.history.replaceState(null, "", "/admin/import-export?tab=import&liveImport=https%3A%2F%2Fexample.org%2Fnews");
    expect(prefilledLiveAddress()).toBe("https://example.org/news");
  } finally {
    window.history.replaceState(null, "", previous);
  }
});

it("returns no prefilled live address during server rendering", () => {
  vi.stubGlobal("window", undefined);
  try {
    expect(prefilledLiveAddress()).toBe("");
  } finally { vi.unstubAllGlobals(); }
});

it("stops polling an export job whose initial response arrives after the tab has closed", async () => {
  let respond!: (value: { jobId: string; phase: string }) => void;
  const start = new Promise<{ jobId: string; phase: string }>(resolve => { respond = resolve; });
  const createShare = vi.fn().mockReturnValueOnce(start).mockRejectedValue(new Error("closed tabs must not poll"));
  const port = createFakeSiteTransferPort({ createShare });
  const { result, unmount } = renderHook(() => useSiteExport({ port, t }), { wrapper: FetchQueryProvider });
  let pending!: Promise<void>;
  act(() => { pending = result.current.exportSite(); });
  expect(createShare).toHaveBeenCalledExactlyOnceWith({});
  unmount();

  await act(async () => {
    respond({ jobId: "delayed-start", phase: "packing" });
    await pending;
  });
  expect(createShare).toHaveBeenCalledExactlyOnceWith({});
});

it("withholds saved-key controls and skips its owner lookup until the authentication check settles", async () => {
  const owner = vi.fn(async () => ({ isOwner: true }));
  const port = createFakeSiteTransferPort({ savedKeysAccess: owner });
  let checking = true;
  const Wrapper: React.FC<React.PropsWithChildren> = ({ children }) => (
    <FetchQueryProvider>
      <AdminBootScopeContext.Provider value={{ principalId: checking ? null : "owner-7", checking }}>
        {children}
      </AdminBootScopeContext.Provider>
    </FetchQueryProvider>
  );
  const { result, rerender } = renderHook(() => useSiteExport({ port, t }), { wrapper: Wrapper });
  await act(async () => {});
  expect(result.current.canManageSavedKeys).toBe(false);
  expect(owner).not.toHaveBeenCalled();
  checking = false;
  rerender();
  await waitFor(() => expect(result.current.canManageSavedKeys).toBe(true));
  expect(owner).toHaveBeenCalledExactlyOnceWith({});
});

it("drops a previous owner's rejected import page without resetting the new owner's pager", async () => {
  let reject!: (error: Error) => void;
  const listImports = vi.fn()
    .mockImplementationOnce(() => new Promise<{ imports: SiteImport[] }>((_resolve, fail) => { reject = fail; }))
    .mockResolvedValueOnce({ imports: [siteImport({ importId: "new-owner-later" })] });
  const onReset = vi.fn();
  const firstPage = { imports: [siteImport({ importId: "old-owner-first" })], nextCursor: "old-cursor" };
  const { result, rerender } = renderHook(({ scopeKey, firstPage }) => useImportHistoryPages({ scopeKey, firstPage, listImports, onReset, t }), {
    initialProps: { scopeKey: "old-owner", firstPage },
  });
  let pending!: Promise<void>;
  act(() => { pending = result.current.loadMore({}); });
  expect(result.current.loadingMore).toBe(true);
  rerender({ scopeKey: "new-owner", firstPage: { imports: [siteImport({ importId: "new-owner-first" })], nextCursor: "new-cursor" } });
  await act(async () => { reject(new ApiError({ status: 400, message: "Expired cursor" }, { code: "INVALID_CURSOR" })); await pending; });
  expect(result.current.imports?.map(row => row.importId)).toEqual(["new-owner-first"]);
  expect(result.current.moreError).toBeNull();
  expect(result.current.loadingMore).toBe(false);
  expect(onReset).not.toHaveBeenCalled();
  await act(() => result.current.loadMore({}));
  expect(listImports.mock.calls).toEqual([[{ cursor: "old-cursor" }, {}], [{ cursor: "new-cursor" }, {}]]);
  expect(result.current.imports?.map(row => row.importId)).toEqual(["new-owner-first", "new-owner-later"]);
  expect(result.current.nextCursor).toBeUndefined();
});

it("refuses Select all before the static roster loads and ignores unknown theme ids", async () => {
  let resolve!: (options: { activeThemeId: string; themes: { themeId: string; name: string }[] }) => void;
  const staticExportOptions = vi.fn(() => new Promise<{ activeThemeId: string; themes: { themeId: string; name: string }[] }>(finish => { resolve = finish; }));
  const port = createFakeSiteTransferPort({ staticExportOptions });
  const { result } = renderHook(() => useStaticExportSelection({ port, t }), { wrapper });
  expect(result.current.staticOptionsLoading).toBe(true);
  act(() => result.current.toggleStaticTheme({ themeId: "not-installed" }));
  expect(result.current.selectedThemeIds).toEqual([]);
  expect(() => result.current.selectAllStaticThemes({ checked: true })).toThrow(/^static export has no loaded sites to select$/);
  act(() => result.current.selectAllStaticThemes({ checked: false }));
  await waitFor(() => expect(staticExportOptions).toHaveBeenCalledExactlyOnceWith({}));
  await act(async () => { resolve({ activeThemeId: "a", themes: [{ themeId: "a", name: "Alpha" }, { themeId: "b", name: "Beta" }] }); });
  await waitFor(() => expect(result.current.staticOptionsLoading).toBe(false));
  // Clearing while loading is deliberate; the arriving active theme must not undo it.
  expect(result.current.selectedThemeIds).toEqual([]);
  act(() => result.current.selectAllStaticThemes({ checked: true }));
  expect(result.current.selectedThemeIds).toEqual(["a", "b"]);
  act(() => result.current.toggleStaticTheme({ themeId: "not-installed" }));
  expect(result.current.selectedThemeIds).toEqual(["a", "b"]);
  expect(result.current.staticExportReady).toBe(true);
});

it("copies the revealed export password through the browser clipboard when no clipboard port is supplied", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const port = createFakeSiteTransferPort({
    savedKeysAccess: async () => ({ isOwner: true }),
    revealSharePassword: async () => ({ password: "private-export-password" }),
  });
  const view = renderHook(() => useSiteExportState({ port, t, clipboard: undefined }), { wrapper });
  try {
    await waitFor(() => expect(view.result.current.canManageSavedKeys).toBe(true));
    await act(() => view.result.current.passwordDisplay.revealPassword({ shareId: "share-7" }));
    expect(view.result.current.passwordDisplay.revealedPassword).toEqual({ shareId: "share-7", password: "private-export-password" });
    await act(() => view.result.current.passwordDisplay.copyPassword());
    expect(writeText).toHaveBeenCalledExactlyOnceWith("private-export-password");
    expect(view.result.current.passwordDisplay.passwordCopied).toBe(true);
    expect(view.result.current.passwordDisplay.passwordError).toBeNull();
  } finally {
    view.unmount();
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});
