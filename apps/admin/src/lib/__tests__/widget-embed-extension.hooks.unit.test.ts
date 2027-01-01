import { ApiError } from "../admin-http/request";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import type { NodeViewProps } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { widgetsApi } from "../../features/widgets/widgets-host-ports";
import { useWidgetEmbedNodeView } from "../widget-embed-extension.hooks";

/**
 * @file Direct coverage for `useWidgetEmbedNodeView` — the state, stale-guarded widget fetch and
 * handlers moved out of `WidgetEmbedNodeView`'s component body. `widget-embed-extension.unit.test.tsx`
 * still drives the same behavior through the rendered node view; this suite pins the hook's own
 * returned contract, including the stale-response guard, against the real hook (nothing mocked but
 * the `api` calls).
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const NO_WHERE_USED = { count: 0, references: [] };

const ACTIVE_WIDGET = {
  id: "w1",
  workspaceId: "ws1",
  slug: "hero-text",
  title: "Hero text",
  status: "active" as const,
  widgetType: "text" as const,
  config: { body: "hi" },
  updatedAt: "2026-01-01",
  version: 1,
};

type GetWidgetResult = Awaited<ReturnType<typeof widgetsApi.getWidget>>;

function fakeProps(
  attrs: { widgetEntryId?: string; placementId?: string; cssClass?: string | null; htmlAttributes?: string | null },
  overrides: Partial<NodeViewProps> = {},
): NodeViewProps {
  return {
    node: { attrs } as unknown as NodeViewProps["node"],
    deleteNode: vi.fn(),
    updateAttributes: vi.fn(),
    ...overrides,
  } as unknown as NodeViewProps;
}

function renderView(props: NodeViewProps) {
  return renderHook((p: NodeViewProps) => useWidgetEmbedNodeView(p), { initialProps: props });
}

/** A `getWidget` whose responses the test settles by id, in any order. */
function deferredGetWidget() {
  const pending = new Map<string, { resolve: (value: GetWidgetResult) => void; reject: (error: unknown) => void }>();
  vi.spyOn(widgetsApi, "getWidget").mockImplementation(
    ({ id }: { id: string }) => new Promise<GetWidgetResult>((resolve, reject) => pending.set(id, { resolve, reject })),
  );
  return pending;
}

describe("useWidgetEmbedNodeView — fetch and display state", () => {
  it("is loading (widget undefined, not broken, no dialog) before getWidget settles", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1", placementId: "p1" }));

    expect(result.current.widget).toBeUndefined();
    expect(result.current.isBroken).toBe(false);
    expect(result.current.nodeClassName).toBe("widget-embed-node");
    expect(result.current.changeDialog).toBeNull();
    expect(result.current.placementId).toBe("p1");
  });

  it("is broken with a null widget, without calling getWidget, when widgetEntryId is missing", () => {
    const getWidget = vi.spyOn(widgetsApi, "getWidget");
    const { result } = renderView(fakeProps({}));

    expect(result.current.widget).toBeNull();
    expect(result.current.isBroken).toBe(true);
    expect(result.current.nodeClassName).toBe("widget-embed-node widget-embed-node--broken");
    expect(result.current.placementId).toBe("");
    expect(getWidget).not.toHaveBeenCalled();
  });

  it("resolves an active widget as not broken", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));

    await waitFor(() => expect(result.current.widget).toEqual(ACTIVE_WIDGET));
    expect(result.current.isBroken).toBe(false);
  });

  it("keeps a resolved but inactive widget, marked broken", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: { ...ACTIVE_WIDGET, status: "trash" }, whereUsed: NO_WHERE_USED });
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));

    await waitFor(() => expect(result.current.isBroken).toBe(true));
    expect(result.current.widget?.title).toBe("Hero text");
  });

  it("a failed fetch leaves a null widget, marked broken", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockRejectedValue(new Error("404"));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));

    await waitFor(() => expect(result.current.widget).toBeNull());
    expect(result.current.isBroken).toBe(true);
  });
});

describe("useWidgetEmbedNodeView — stale responses are dropped", () => {
  it("ignores a late success for the previous widgetEntryId", async () => {
    const pending = deferredGetWidget();
    const { result, rerender } = renderView(fakeProps({ widgetEntryId: "w1" }));
    rerender(fakeProps({ widgetEntryId: "w2" }));

    await act(async () => {
      pending.get("w2")!.resolve({ widget: { ...ACTIVE_WIDGET, id: "w2", title: "Second" }, whereUsed: NO_WHERE_USED });
    });
    await act(async () => {
      pending.get("w1")!.resolve({ widget: { ...ACTIVE_WIDGET, title: "First" }, whereUsed: NO_WHERE_USED });
    });

    expect(result.current.widget?.title).toBe("Second");
    expect(result.current.isBroken).toBe(false);
  });

  it("ignores a late failure for the previous widgetEntryId", async () => {
    const pending = deferredGetWidget();
    const { result, rerender } = renderView(fakeProps({ widgetEntryId: "w1" }));
    rerender(fakeProps({ widgetEntryId: "w2" }));

    await act(async () => {
      pending.get("w2")!.resolve({ widget: { ...ACTIVE_WIDGET, id: "w2", title: "Second" }, whereUsed: NO_WHERE_USED });
    });
    await act(async () => {
      pending.get("w1")!.reject(new Error("404"));
    });

    expect(result.current.widget?.title).toBe("Second");
    expect(result.current.isBroken).toBe(false);
  });

  it("a pending response settles after unmount without throwing", async () => {
    const pending = deferredGetWidget();
    const { unmount } = renderView(fakeProps({ widgetEntryId: "w1" }));
    unmount();

    await expect(
      act(async () => {
        pending.get("w1")!.resolve({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
      }),
    ).resolves.not.toThrow();
  });
});

describe("useWidgetEmbedNodeView — Change dialog and Remove", () => {
  it("openChange yields no dialog until a widget has resolved to scope it to", async () => {
    let resolve!: (value: GetWidgetResult) => void;
    vi.spyOn(widgetsApi, "getWidget").mockImplementation(() => new Promise<GetWidgetResult>((r) => (resolve = r)));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));

    act(() => result.current.openChange());
    expect(result.current.changeDialog).toBeNull();

    await act(async () => {
      resolve({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    });
    expect(result.current.changeDialog?.widgetType).toBe("text");
  });

  it("onUseExisting points the node at the chosen widget and closes the dialog", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(result.current.widget).toBeTruthy());
    act(() => result.current.openChange());

    act(() => result.current.changeDialog!.onUseExisting({ id: "w2" }));

    expect(updateAttributes).toHaveBeenCalledWith({ widgetEntryId: "w2" });
    expect(result.current.changeDialog).toBeNull();
  });

  it("onCreateNew creates a widget of the current type, then points the node at it", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    const createWidget = vi.spyOn(widgetsApi, "createWidget").mockResolvedValue({ widget: { ...ACTIVE_WIDGET, id: "w-new" } });
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(result.current.widget).toBeTruthy());
    act(() => result.current.openChange());

    await act(async () => {
      await result.current.changeDialog!.onCreateNew({ title: "New one", config: { body: "x" } });
    });

    expect(createWidget).toHaveBeenCalledWith({ widgetType: "text", title: "New one", config: { body: "x" } });
    expect(updateAttributes).toHaveBeenCalledWith({ widgetEntryId: "w-new" });
    expect(result.current.changeDialog).toBeNull();
  });

  it("a failed onCreateNew alerts the describable error and leaves the node and dialog untouched", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    vi.spyOn(widgetsApi, "createWidget").mockRejectedValue(new ApiError({ status: 409, message: "title already taken" }));
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(result.current.widget).toBeTruthy());
    act(() => result.current.openChange());

    await act(async () => {
      const dialog = result.current.changeDialog;
      if (!dialog) throw new Error("Expected the change dialog");
      await dialog.onCreateNew({ title: "Doomed", config: {} });
    });

    expect(alertSpy).toHaveBeenCalledWith("title already taken");
    expect(updateAttributes).not.toHaveBeenCalled();
    expect(result.current.changeDialog).not.toBeNull();
  });

  it("a widget creation failure reports the safe cause and next step and leaves the node and dialog untouched", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    vi.spyOn(widgetsApi, "createWidget").mockRejectedValue(new Error("quota exceeded"));
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(result.current.widget).toBeTruthy());
    act(() => result.current.openChange());

    await act(async () => {
      const dialog = result.current.changeDialog;
      if (!dialog) throw new Error("Expected the change dialog");
      await dialog.onCreateNew({ title: "Doomed", config: {} });
    });

    expect(alertSpy).toHaveBeenCalledWith("The widget could not be created (quota exceeded). Check the widget list before trying again.");
    expect(updateAttributes).not.toHaveBeenCalled();
    expect(result.current.changeDialog).not.toBeNull();
  });

  it("onCancel closes the dialog without updating the node", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(result.current.widget).toBeTruthy());
    act(() => result.current.openChange());

    act(() => result.current.changeDialog!.onCancel());

    expect(result.current.changeDialog).toBeNull();
    expect(updateAttributes).not.toHaveBeenCalled();
  });

  it("remove deletes the node", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const deleteNode = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { deleteNode }));

    result.current.remove();

    expect(deleteNode).toHaveBeenCalledTimes(1);
  });
});

// Style dialog (2026-09-23, W2): mirrors `media-embed-extension.hooks.ts`'s own Edit dialog, minus
// `alt`, which the widget node has no concept of.
describe("useWidgetEmbedNodeView — Style dialog", () => {
  it("styleInitial reflects the node's current cssClass/htmlAttributes, with alt always null", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1", cssClass: "hero", htmlAttributes: 'data-kui="x"' }));

    expect(result.current.styleInitial).toEqual({ alt: null, cssClass: "hero", htmlAttributes: 'data-kui="x"' });
  });

  it("defaults styleInitial's cssClass/htmlAttributes to null when the node has neither set", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));

    expect(result.current.styleInitial).toEqual({ alt: null, cssClass: null, htmlAttributes: null });
  });

  it("is not gated on the widget having resolved: styling starts false and opens on demand regardless", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }));
    expect(result.current.styling).toBe(false);

    act(() => result.current.openStyle());

    expect(result.current.styling).toBe(true);
  });

  it("closeStyle closes the dialog without updating the node", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    act(() => result.current.openStyle());

    act(() => result.current.closeStyle());

    expect(result.current.styling).toBe(false);
    expect(updateAttributes).not.toHaveBeenCalled();
  });

  it("saveStyle writes cssClass and htmlAttributes onto the node (never alt) and closes the dialog", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const updateAttributes = vi.fn();
    const { result } = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    act(() => result.current.openStyle());

    act(() => result.current.saveStyle({ alt: "ignored", cssClass: "hero", htmlAttributes: 'data-kui="x"' }));

    expect(updateAttributes).toHaveBeenCalledWith({ cssClass: "hero", htmlAttributes: 'data-kui="x"' });
    expect(result.current.styling).toBe(false);
  });
});

// Per-placement content override (mediawidget contract): only media/gallery widgets expose it.
describe("useWidgetEmbedNodeView — placement content", () => {
  const MEDIA_WIDGET = { ...ACTIVE_WIDGET, widgetType: "media" as const, config: { mediaId: "m1" } };

  /** Renders a node pointing at the media widget, waits for it to resolve, and opens Style. */
  async function openMediaStyle(updateAttributes = vi.fn()) {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: MEDIA_WIDGET, whereUsed: NO_WHERE_USED });
    const view = renderView(fakeProps({ widgetEntryId: "w1" }, { updateAttributes }));
    await waitFor(() => expect(view.result.current.widget).toEqual(MEDIA_WIDGET));
    act(() => view.result.current.openStyle());
    return view;
  }

  it("seeds the draft from the widget's own content when the Style dialog opens", async () => {
    const { result } = await openMediaStyle();

    expect(result.current.placementContent).toMatchObject({ custom: false, content: { mediaId: "m1" }, widgetType: "media" });
  });

  it("is absent for a media widget while the Style dialog is closed", async () => {
    const { result } = await openMediaStyle();

    act(() => result.current.closeStyle());

    expect(result.current.placementContent).toBeNull();
  });

  it("setCustom switches the draft to a custom override", async () => {
    const { result } = await openMediaStyle();

    act(() => result.current.placementContent!.setCustom({ custom: true }));

    expect(result.current.placementContent).toMatchObject({ custom: true, content: { mediaId: "m1" } });
  });

  it("setContent replaces the draft content", async () => {
    const { result } = await openMediaStyle();

    act(() => result.current.placementContent!.setContent({ content: { mediaId: "m2" } }));

    expect(result.current.placementContent).toMatchObject({ custom: false, content: { mediaId: "m2" } });
  });

  it("saveStyle writes a custom override as the node's content", async () => {
    const updateAttributes = vi.fn();
    const { result } = await openMediaStyle(updateAttributes);
    act(() => result.current.placementContent!.setCustom({ custom: true }));
    act(() => result.current.placementContent!.setContent({ content: { mediaId: "m2" } }));

    act(() => result.current.saveStyle({ alt: null, cssClass: "hero", htmlAttributes: null }));

    expect(updateAttributes).toHaveBeenCalledWith({ cssClass: "hero", htmlAttributes: null, content: { mediaId: "m2" } });
  });

  it("saveStyle writes null content when the widget's own content is kept", async () => {
    const updateAttributes = vi.fn();
    const { result } = await openMediaStyle(updateAttributes);

    act(() => result.current.saveStyle({ alt: null, cssClass: null, htmlAttributes: null }));

    expect(updateAttributes).toHaveBeenCalledWith({ cssClass: null, htmlAttributes: null, content: null });
  });
});
