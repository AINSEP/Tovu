import { useMediaItemLinkWithScreenEntry } from "../hooks/use-media-item-screen-entry.hooks";
import { afterEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { publishAgentScreenRoute, readAgentScreenContext, resetAgentScreenContext } from "@jini-ai/admin/shell/lib/agent-screen-context";
import { useMediaItemLinkWithAgentEntry } from "../hooks/use-media-item-agent-entry.hooks";

/** `/admin/media?id=<id>` opens one asset; the assistant's page context must name that same asset. */
const ASSET = { id: "media-7", title: "harbour.jpg" } as AdminMedia;

afterEach(() => { resetAgentScreenContext(); });

function render({ editingId, media }: { editingId: string | null; media: AdminMedia[] | null }) {
  publishAgentScreenRoute({ path: "/media", section: "media", view: null });
  return renderHook(props => useMediaItemLinkWithAgentEntry(props), {
    initialProps: { itemId: editingId, activeTab: "all" as const, media, editingId, setEditingId: () => {} },
  });
}

describe("the open media asset in the assistant's page context", () => {
  it("publishes the same entry through both media link adapters", () => {
    render({ editingId: ASSET.id, media: [ASSET] });
    const panelEntry = readAgentScreenContext()?.entry;
    resetAgentScreenContext();
    publishAgentScreenRoute({ path: "/media", section: "media", view: null });
    renderHook(() => useMediaItemLinkWithScreenEntry({
      itemId: ASSET.id, activeTab: "all", editingId: ASSET.id, media: [ASSET], setEditingId: () => {},
    }));
    expect(readAgentScreenContext()?.entry).toEqual(panelEntry);
  });

  it("names the asset whose detail dialog is open", () => {
    render({ editingId: ASSET.id, media: [ASSET] });
    expect(readAgentScreenContext()?.entry).toEqual({ kind: "media-asset", id: "media-7", title: "harbour.jpg" });
  });

  it("names no asset while the grid is shown or the list has not loaded", () => {
    render({ editingId: null, media: [ASSET] });
    expect(readAgentScreenContext()?.entry).toBeUndefined();
    resetAgentScreenContext();
    render({ editingId: ASSET.id, media: null });
    expect(readAgentScreenContext()?.entry).toBeUndefined();
  });

  it("names no asset for an id the loaded library does not hold, and still reports it as not found", () => {
    const { result } = render({ editingId: "media-gone", media: [ASSET] });
    expect(readAgentScreenContext()?.entry).toBeUndefined();
    expect(result.current.notFound).toBe(true);
  });

  it("stops naming the asset once the dialog closes", () => {
    const { rerender } = render({ editingId: ASSET.id, media: [ASSET] });
    rerender({ itemId: null, activeTab: "all", media: [ASSET], editingId: null, setEditingId: () => {} });
    expect(readAgentScreenContext()?.entry).toBeUndefined();
  });
});
