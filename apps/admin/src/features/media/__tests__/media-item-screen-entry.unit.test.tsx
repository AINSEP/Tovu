import { expect, test, vi } from "vitest";
import { useMediaItemLinkWithScreenEntry } from "../hooks/use-media-item-screen-entry.hooks";
import { createAdminContentExecutors } from "@/lib/admin-live-content";

const media = [{ id: "m1", title: "Hero", slug: "hero" }] as never;

function publishedFor(editingId: string | null) {
  const useScreenEntry = vi.fn();
  const useItemLink = vi.fn(() => ({ notFound: false }));
  useMediaItemLinkWithScreenEntry(
    { itemId: editingId, activeTab: "all", media, editingId, setEditingId: vi.fn() },
    { useItemLink, useScreenEntry },
  );
  return useScreenEntry.mock.calls[0]?.[0].entry;
}

test("only an item found in the loaded library is reported as the open entry", () => {
  expect(publishedFor("m1")).toEqual({ kind: "media-asset", id: "m1", title: "Hero" });
  expect(publishedFor("missing")).toBeNull();
  expect(publishedFor(null)).toBeNull();
});

test("page context names the open media item when no editor is mounted", async () => {
  const execute = createAdminContentExecutors({
    readScreen: () => ({ path: "/media", section: "media", entry: { kind: "media-asset", id: "m1", title: "Hero" } }),
    readEditor: () => null,
    readPath: () => "/media",
    isAttached: () => true,
  });
  expect(await execute.get_page_context("get_page_context", {})).toMatchObject({ status: "ok", entry: { id: "m1", kind: "media-asset" } });
});
