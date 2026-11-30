import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ApiError } from "@/lib/admin-http/request";
import { useShareCredentialGate } from "../hooks/use-share-credential-gate.hooks";
import { createFakeSiteTransferPort, type ShareDownloadRefusal, type SiteShare } from "../hooks/site-transfer-dependencies.hooks";

const t = (key: string) => key;
const share: SiteShare = {
  shareId: "credentials-7", file: "private.tovu.zip", bytes: 12, url: null,
  status: "active", createdAt: "2026-11-28T12:00:00Z", downloadUrl: "/download/credentials-7",
  needsAcknowledgement: true, credentialWarnings: [{ path: "settings.db", kind: "API key" }],
};

it("keeps saved warnings when a 403 has none and scopes the refusal to its share", async () => {
  const refusal = { status: 403, credentialWarnings: [] };
  const port = createFakeSiteTransferPort({ shareDownloadRefusal: async () => refusal });
  const { result } = renderHook(() => useShareCredentialGate({ port, t, refresh: vi.fn(), onDownloadError: vi.fn() }));
  await act(() => result.current.download(share));
  expect(result.current.credentialGate(share)).toEqual({
    warnings: [{ path: "settings.db", kind: "API key" }], message: null, acknowledging: false, error: null,
  });
  expect(result.current.credentialGate({ ...share, shareId: "clean", needsAcknowledgement: false })).toBeNull();
  expect(result.current.credentialGate({ ...share, status: "revoked" })).toBeNull();
  expect(result.current.credentialGate({ ...share, shareId: "legacy", credentialWarnings: undefined })).toEqual({
    warnings: [], message: null, acknowledging: false, error: null,
  });
});

it("ignores a second acknowledgement while the first is pending and retries a refused save", async () => {
  let reject!: (error: Error) => void;
  const acknowledgeShare = vi.fn()
    .mockImplementationOnce(() => new Promise<SiteShare>((_resolve, fail) => { reject = fail; }))
    .mockResolvedValue(share);
  const refresh = vi.fn();
  const port = createFakeSiteTransferPort({ acknowledgeShare });
  const { result } = renderHook(() => useShareCredentialGate({ port, t, refresh, onDownloadError: vi.fn() }));
  let pending!: Promise<void>;
  act(() => { pending = result.current.acknowledge(share); });
  expect(result.current.credentialGate(share)?.acknowledging).toBe(true);
  await act(() => result.current.acknowledge({ ...share, shareId: "other" }));
  expect(acknowledgeShare.mock.calls).toEqual([[{ shareId: "credentials-7" }]]);
  await act(async () => { reject(new ApiError({ status: 403, message: "Consent was refused." })); await pending; });
  expect(result.current.credentialGate(share)).toMatchObject({ acknowledging: false, error: "Consent was refused." });
  expect(result.current.credentialGate({ ...share, shareId: "other" })?.error).toBeNull();
  await act(() => result.current.acknowledge(share));
  expect(result.current.credentialGate(share)).toBeNull();
  expect(acknowledgeShare.mock.calls).toEqual([[{ shareId: "credentials-7" }], [{ shareId: "credentials-7" }]]);
  expect(refresh.mock.calls).toEqual([[], []]);
});

it("does not download a different share when its consent is saved", async () => {
  const downloadShare = vi.fn();
  const probe = vi.fn(async () => null);
  const port = createFakeSiteTransferPort({ downloadShare, shareDownloadRefusal: probe, acknowledgeShare: async () => share });
  const { result } = renderHook(() => useShareCredentialGate({ port, t, refresh: vi.fn(), onDownloadError: vi.fn() }));
  await act(() => result.current.downloadWhenAllowed(share));
  await act(() => result.current.acknowledge({ ...share, shareId: "other" }));
  expect(probe).not.toHaveBeenCalled();
  expect(downloadShare).not.toHaveBeenCalled();
  expect(result.current.credentialGate(share)?.warnings).toEqual([{ path: "settings.db", kind: "API key" }]);
  await act(() => result.current.acknowledge(share));
  expect(probe).toHaveBeenCalledExactlyOnceWith({ share });
  expect(downloadShare).toHaveBeenCalledExactlyOnceWith({ share });
  expect(result.current.credentialGate(share)).toBeNull();
});

it("drops a download response arriving after unmount", async () => {
  let resolve!: (refusal: ShareDownloadRefusal | null) => void;
  const probe = vi.fn(() => new Promise<ShareDownloadRefusal | null>(finish => { resolve = finish; }));
  const downloadShare = vi.fn();
  const onDownloadError = vi.fn();
  const port = createFakeSiteTransferPort({ shareDownloadRefusal: probe, downloadShare });
  const { result, unmount } = renderHook(() => useShareCredentialGate({ port, t, refresh: vi.fn(), onDownloadError }));
  let pending!: Promise<void>;
  act(() => { pending = result.current.download(share); });
  expect(probe).toHaveBeenCalledExactlyOnceWith({ share });
  unmount();
  await act(async () => { resolve(null); await pending; });
  expect(downloadShare).not.toHaveBeenCalled();
  expect(onDownloadError).not.toHaveBeenCalled();
});

it("does not resume a pending download when acknowledgement finishes after unmount", async () => {
  let resolve!: (value: SiteShare) => void;
  const acknowledgeShare = vi.fn(() => new Promise<SiteShare>(finish => { resolve = finish; }));
  const probe = vi.fn(async () => null);
  const refresh = vi.fn();
  const downloadShare = vi.fn();
  const port = createFakeSiteTransferPort({ acknowledgeShare, shareDownloadRefusal: probe, downloadShare });
  const { result, unmount } = renderHook(() => useShareCredentialGate({ port, t, refresh, onDownloadError: vi.fn() }));
  await act(() => result.current.downloadWhenAllowed(share));
  let pending!: Promise<void>;
  act(() => { pending = result.current.acknowledge(share); });
  expect(acknowledgeShare).toHaveBeenCalledExactlyOnceWith({ shareId: "credentials-7" });
  unmount();
  await act(async () => { resolve(share); await pending; });
  expect(probe).not.toHaveBeenCalled();
  expect(downloadShare).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledExactlyOnceWith();
});

it("refreshes after a failed consent save on a closed tab without starting its queued download", async () => {
  let reject!: (error: Error) => void;
  const acknowledgeShare = vi.fn(() => new Promise<SiteShare>((_resolve, fail) => { reject = fail; }));
  const probe = vi.fn(async () => null);
  const refresh = vi.fn();
  const downloadShare = vi.fn();
  const port = createFakeSiteTransferPort({ acknowledgeShare, shareDownloadRefusal: probe, downloadShare });
  const { result, unmount } = renderHook(() => useShareCredentialGate({ port, t, refresh, onDownloadError: vi.fn() }));
  await act(() => result.current.downloadWhenAllowed(share));
  let pending!: Promise<void>;
  act(() => { pending = result.current.acknowledge(share); });
  expect(acknowledgeShare).toHaveBeenCalledExactlyOnceWith({ shareId: "credentials-7" });
  unmount();
  await act(async () => { reject(new Error("Connection closed")); await pending; });
  expect(probe).not.toHaveBeenCalled();
  expect(downloadShare).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledExactlyOnceWith();
});
