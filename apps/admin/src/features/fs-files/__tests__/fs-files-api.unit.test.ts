import { expect, it, vi } from "vitest";

import { ApiError } from "../../../lib/admin-http/request";
import { nativeFolderPickerDeps } from "../api/fs-files-api";

const isFolderPickerBusyError = ({ error }: { error: unknown }) => nativeFolderPickerDeps.isDialogAlreadyOpen(error);

/**
 * @file The host binding `AssistantDock` passes to `@jini-ai/admin`'s `useNativeFolderPicker` as
 * `isDialogAlreadyOpen`: only the folder-picker route's 409 (a dialog already open in another tab)
 * keeps the button usable; every other rejection hides it.
 */

it("treats only an ApiError 409 as a dialog already open", () => {
  expect(nativeFolderPickerDeps.isDialogAlreadyOpen(new ApiError({ message: "busy", status: 409 }))).toBe(true);
  expect(nativeFolderPickerDeps.isDialogAlreadyOpen(new ApiError({ message: "picker-failed", status: 500 }))).toBe(false);
  expect(nativeFolderPickerDeps.isDialogAlreadyOpen(new ApiError({ message: "not found", status: 404 }))).toBe(false);
  expect(nativeFolderPickerDeps.isDialogAlreadyOpen(Object.assign(new Error("busy"), { status: 409 }))).toBe(false);
});

it("does not ask for the folder dialog from a hosted address", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("location", { hostname: "shop.example.com" });
  try {
    await expect(nativeFolderPickerDeps.probe()).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

