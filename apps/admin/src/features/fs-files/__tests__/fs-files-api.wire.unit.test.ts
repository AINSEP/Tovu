import { afterEach, expect, it, vi } from "vitest";
import { fsFilesApi, nativeFolderPickerDeps } from "../api/fs-files-api";
import { adminFailureChannel } from "../../../lib/admin-failure-channel";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  adminFailureChannel.reset();
});

it("clears the custom root with DELETE and preserves cancel's null path", async () => {
  const fetch = vi.fn(async () => new Response('{"path":null}', { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await fsFilesApi.clearFsFilesCustomRoot()).toEqual({ path: null });
  expect(fetch).toHaveBeenLastCalledWith("/api/admin/v1/workspaces/workspace-local/fs-files/custom-root", expect.objectContaining({ method: "DELETE" }));
  expect(await fsFilesApi.pickFolder()).toEqual({ path: null });
  expect(fetch).toHaveBeenLastCalledWith("/api/admin/v1/workspaces/workspace-local/fs-files/folder-picker", expect.objectContaining({ method: "POST" }));
});

it("waits for a folder choice beyond the admin request deadline", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Deadline elapsed", "TimeoutError")), ms);
    return controller.signal;
  });
  let choose!: (response: Response) => void;
  const dialog = new Promise<Response>(resolve => { choose = resolve; });
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
    if (init.method === "GET") return Promise.resolve(Response.json({ available: true }));
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      void dialog.then(resolve, reject);
    });
  }));

  const result = nativeFolderPickerDeps.pick().then(path => ({ path }), error => ({ error }));
  await fsFilesApi.getFolderPicker();
  await vi.advanceTimersByTimeAsync(61_000);
  choose(Response.json({ path: "/example" }));

  expect(await result).toEqual({ path: { path: "/example" } });
  expect(timeout).toHaveBeenCalledExactlyOnceWith(60_000);
  expect(adminFailureChannel.getSnapshot()).toBeNull();
});

it("names the folder chooser and the missing response in its failure notice", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  await expect(nativeFolderPickerDeps.pick()).rejects.toThrow(/cannot reach/);
  const failure = adminFailureChannel.getSnapshot();
  expect(failure?.message).toBe("The folder chooser could not be opened.");
  expect(failure?.cause).toMatch(/No server response/);
});
