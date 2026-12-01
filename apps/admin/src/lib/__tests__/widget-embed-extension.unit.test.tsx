import { act, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorContent, type NodeViewProps } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mediaApi } from "../../features/media/api/media-api";
import { widgetsApi } from "../../features/widgets/widgets-host-ports";
import { ApiError } from "../admin-http/request";
import { WidgetEmbed, WidgetEmbedInsertControl, WidgetEmbedNodeView, WidgetEmbedStatus, widgetTypeLabel } from "../widget-embed-extension";

/**
 * @file First test file for `widget-embed-extension.tsx` (18.6% before this pass, no dedicated test
 * file — flagged in the coverage audit's risk ranking, rank #14, `WidgetEmbedNodeView` cog 10/cyc 12).
 *
 * Three surfaces, three different testing strategies:
 * - `WidgetEmbedNodeView` (exported for this reason) — a plain React component once given fake
 *   `NodeViewProps`, so every loading/broken/success/change/remove state is asserted directly.
 * - `WidgetEmbed` itself — a real `@tiptap/core` `Editor` (StarterKit + this extension), so
 *   `addAttributes`/`parseHTML`/`renderHTML`/`addCommands` are proven through the actual TipTap
 *   pipeline rather than by re-deriving what each option object "should" do.
 * - `WidgetEmbedInsertControl` / the private `insertWidgetEmbedAtCursor`+`newPlacementId` pair — only
 *   reachable through the full "insert widget" UI flow (`WidgetAddControl` -> `WidgetPickerDialog`),
 *   mirroring `WidgetPickerDialog.unit.test.tsx`'s own fetch-stub pattern.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

function fakeNodeViewProps(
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

describe("WidgetEmbedNodeView", () => {
  it("shows 'Loading widget…' before the getWidget fetch resolves", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(screen.getByText("Loading widget…")).toBeInTheDocument();
  });

  it("renders broken, without even calling getWidget, when widgetEntryId is missing", () => {
    const getWidget = vi.spyOn(widgetsApi, "getWidget");
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ placementId: "p1" })} />);

    expect(screen.getByLabelText("Broken widget reference")).toBeInTheDocument();
    expect(screen.getByText(/Widget unavailable/)).toBeInTheDocument();
    expect(getWidget).not.toHaveBeenCalled();
  });

  it("renders broken when the fetch rejects (e.g. the widget was purged)", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockRejectedValue(new Error("404"));
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(await screen.findByLabelText("Broken widget reference")).toBeInTheDocument();
    // No widget was ever resolved, so the "(title)" suffix must not render either.
    expect(screen.getByText("⚠ Widget unavailable")).toBeInTheDocument();
  });

  it("renders broken with the widget's own title when it resolved but is not active", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: { ...ACTIVE_WIDGET, status: "trash" }, whereUsed: NO_WHERE_USED });
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(await screen.findByText("⚠ Widget unavailable (Hero text)")).toBeInTheDocument();
  });

  it("renders the widget's title and type label once resolved and active", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(await screen.findByText("Hero text")).toBeInTheDocument();
    expect(screen.getByText("(Text)")).toBeInTheDocument();
    expect(screen.queryByLabelText("Broken widget reference")).not.toBeInTheDocument();
  });

  it("falls back to the raw widgetType string when it matches no WIDGET_TYPE_OPTIONS label", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({
      widget: { ...ACTIVE_WIDGET, widgetType: "not-a-real-type" as unknown as typeof ACTIVE_WIDGET.widgetType },
      whereUsed: NO_WHERE_USED,
    });
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(await screen.findByText("(not-a-real-type)")).toBeInTheDocument();
  });

  // Stale-response race (e6-o4, 2026-09-14): the fetch effect had no guard, so when the node's
  // widgetEntryId changed (Change -> updateAttributes) while the previous id's getWidget was still in
  // flight, whichever response settled LAST won — the node could show a widget it no longer points at.
  type GetWidgetResult = Awaited<ReturnType<typeof widgetsApi.getWidget>>;

  it("a late response for a widget the node no longer points at does not overwrite the current widget", async () => {
    const pending = new Map<string, { resolve: (value: GetWidgetResult) => void; reject: (error: unknown) => void }>();
    vi.spyOn(widgetsApi, "getWidget").mockImplementation(
      ({ id }: { id: string }) => new Promise<GetWidgetResult>((resolve, reject) => pending.set(id, { resolve, reject })),
    );
    const { rerender } = render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);
    rerender(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w2", placementId: "p1" })} />);

    await act(async () => {
      pending.get("w2")!.resolve({ widget: { ...ACTIVE_WIDGET, id: "w2", title: "Second widget" }, whereUsed: NO_WHERE_USED });
    });
    expect(screen.getByText("Second widget")).toBeInTheDocument();

    await act(async () => {
      pending.get("w1")!.resolve({ widget: { ...ACTIVE_WIDGET, title: "First widget" }, whereUsed: NO_WHERE_USED });
    });

    expect(screen.getByText("Second widget")).toBeInTheDocument();
    expect(screen.queryByText("First widget")).not.toBeInTheDocument();
  });

  it("a late failure for a widget the node no longer points at does not mark the current, resolved widget broken", async () => {
    const pending = new Map<string, { resolve: (value: GetWidgetResult) => void; reject: (error: unknown) => void }>();
    vi.spyOn(widgetsApi, "getWidget").mockImplementation(
      ({ id }: { id: string }) => new Promise<GetWidgetResult>((resolve, reject) => pending.set(id, { resolve, reject })),
    );
    const { rerender } = render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);
    rerender(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w2", placementId: "p1" })} />);

    await act(async () => {
      pending.get("w2")!.resolve({ widget: { ...ACTIVE_WIDGET, id: "w2", title: "Second widget" }, whereUsed: NO_WHERE_USED });
    });
    await act(async () => {
      pending.get("w1")!.reject(new Error("404"));
    });

    expect(screen.getByText("Second widget")).toBeInTheDocument();
    expect(screen.queryByLabelText("Broken widget reference")).not.toBeInTheDocument();
  });

  it("a late response for the previous widget does not un-break a node whose widgetEntryId was cleared", async () => {
    let resolveW1!: (value: GetWidgetResult) => void;
    vi.spyOn(widgetsApi, "getWidget").mockImplementation(
      () =>
        new Promise<GetWidgetResult>((resolve) => {
          resolveW1 = resolve;
        }),
    );
    const { rerender } = render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);
    rerender(<WidgetEmbedNodeView {...fakeNodeViewProps({ placementId: "p1" })} />);
    expect(screen.getByLabelText("Broken widget reference")).toBeInTheDocument();

    await act(async () => {
      resolveW1({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    });

    expect(screen.getByLabelText("Broken widget reference")).toBeInTheDocument();
    expect(screen.queryByText("Hero text")).not.toBeInTheDocument();
  });

  it("Remove calls deleteNode", async () => {
    const user = userEvent.setup();
    const deleteNode = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { deleteNode })} />);
    await screen.findByText("Hero text");

    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(deleteNode).toHaveBeenCalledTimes(1);
  });

  it("Change opens the widget picker dialog scoped to the resolved widget's own type", async () => {
    const user = userEvent.setup();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: { ...ACTIVE_WIDGET, widgetType: "social-links", title: "Social widget", config: { links: [] } }, whereUsed: NO_WHERE_USED });
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ widgets: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);
    await screen.findByText("Social widget");

    await user.click(screen.getByRole("button", { name: "Change" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Social Links/i })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/widgets?"))).toBe(true));
    const listCall = fetchMock.mock.calls.find(([url]) => String(url).includes("/widgets?"))!;
    expect(new URL(String(listCall[0]), "http://localhost").searchParams.get("widgetType")).toBe("social-links");
  });

  it("Change is unavailable while the widget hasn't resolved yet (no widget to scope the dialog to)", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    // The Change button itself always renders, but clicking it while `widget` is still `undefined`
    // must not throw or open a dialog scoped to nothing (`changing && widget` guard).
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("selecting an existing instance from the Change dialog updates the node's widgetEntryId and closes the dialog", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ widgets: [{ ...ACTIVE_WIDGET, id: "w2", title: "Other text widget" }] }), { status: 200 })),
      ),
    );
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Change" }));

    // The custom `Select` component (not a native `<select>`) — click to open, then click the
    // option by its visible label, the same pattern `Select.unit.test.tsx` itself uses.
    const combobox = await screen.findByRole("combobox", { name: /existing text widgets/i });
    await user.click(combobox);
    await user.click(screen.getByRole("option", { name: "Other text widget" }));
    await user.click(screen.getByRole("button", { name: "Use this widget" }));

    expect(updateAttributes).toHaveBeenCalledWith({ widgetEntryId: "w2" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("creating a new instance from the Change dialog updates widgetEntryId to the newly created widget's id", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    vi.spyOn(widgetsApi, "createWidget").mockResolvedValue({ widget: { ...ACTIVE_WIDGET, id: "w-new" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ widgets: [] }), { status: 200 })));
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Change" }));
    await screen.findByRole("dialog");

    await user.type(screen.getByLabelText("Title"), "A brand new text widget");
    await user.click(screen.getByRole("button", { name: "Create and place" }));

    await waitFor(() => expect(updateAttributes).toHaveBeenCalledWith({ widgetEntryId: "w-new" }));
  });

  it.each([
    [new ApiError({ message: "title already taken", status: 409 }), "title already taken"],
    [new Error("private create failure"), "failed to create widget"],
  ])("a failed create-new in the Change dialog alerts the describable error rather than updating anything (%s)", async (error, message) => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    // API diagnostics are displayable; a plain Error is private under B259.
    vi.spyOn(widgetsApi, "createWidget").mockRejectedValue(error);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ widgets: [] }), { status: 200 })));
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Change" }));
    await screen.findByRole("dialog");

    await user.type(screen.getByLabelText("Title"), "Doomed widget");
    await user.click(screen.getByRole("button", { name: "Create and place" }));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledExactlyOnceWith(message));
    expect(updateAttributes).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("Cancel from the Change dialog closes it without updating the node", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ widgets: [] }), { status: 200 })));
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Change" }));
    await screen.findByRole("dialog");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(updateAttributes).not.toHaveBeenCalled();
  });

  it("Style opens a dialog seeded from the node's cssClass/htmlAttributes, without an Alt field", async () => {
    const user = userEvent.setup();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(
      <WidgetEmbedNodeView
        {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1", cssClass: "hero", htmlAttributes: 'data-kui="x"' })}
      />,
    );
    await screen.findByText("Hero text");

    await user.click(screen.getByRole("button", { name: "Style" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("CSS class (optional)")).toHaveValue("hero");
    // HTML attributes are the widget editor's key = value rows over the same string (2026-10-11).
    expect(screen.getByRole("group", { name: "HTML attributes (optional)" })).toBeInTheDocument();
    expect(screen.getByLabelText("Attribute name 1")).toHaveValue("data-kui");
    expect(screen.getByLabelText("Attribute value 1")).toHaveValue("x");
    expect(screen.queryByLabelText(/Alt text/)).not.toBeInTheDocument();
  });

  it("Style's attribute rows save back as the node's htmlAttributes string", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1", htmlAttributes: 'data-kui="x"' }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Style" }));
    await screen.findByRole("dialog");

    await user.click(screen.getByRole("button", { name: "Add attribute" }));
    await user.type(screen.getByLabelText("Attribute name 2"), "aria-label");
    await user.type(screen.getByLabelText("Attribute value 2"), "Hero");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateAttributes).toHaveBeenCalledWith(expect.objectContaining({ htmlAttributes: 'data-kui="x" aria-label="Hero"' }));
  });

  it("Style is available even before the widget has resolved, unlike Change", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" })} />);

    expect(screen.getByRole("button", { name: "Style" })).toBeInTheDocument();
  });

  it("saving the Style dialog writes cssClass/htmlAttributes onto the node and closes the dialog", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Style" }));
    await screen.findByRole("dialog");

    await user.type(screen.getByLabelText("CSS class (optional)"), "hero");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateAttributes).toHaveBeenCalledWith({ cssClass: "hero", htmlAttributes: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("for a media widget, Style offers this spot's content choice and saves 'use the widget's content' as a null override", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    const mediaWidget = { ...ACTIVE_WIDGET, title: "Photo strip", widgetType: "media" as const, config: { mode: "media", items: [], layout: "grid" } };
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: mediaWidget, whereUsed: NO_WHERE_USED } as unknown as Awaited<ReturnType<typeof widgetsApi.getWidget>>);
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Photo strip");
    await user.click(screen.getByRole("button", { name: "Style" }));
    await screen.findByRole("dialog");

    expect(screen.getByRole("group", { name: "Content for this spot" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Use the widget's content" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Custom for this post" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateAttributes).toHaveBeenCalledWith({ cssClass: null, htmlAttributes: null, content: null });
  });

  it("Cancel from the Style dialog closes it without updating the node", async () => {
    const user = userEvent.setup();
    const updateAttributes = vi.fn();
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "p1" }, { updateAttributes })} />,
    );
    await screen.findByText("Hero text");
    await user.click(screen.getByRole("button", { name: "Style" }));
    await screen.findByRole("dialog");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(updateAttributes).not.toHaveBeenCalled();
  });

  it("a missing placementId falls back to an empty string rather than the literal 'undefined'", () => {
    vi.spyOn(widgetsApi, "getWidget").mockReturnValue(new Promise(() => {}));
    const { container } = render(<WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1" })} />);

    expect(container.querySelector('input[type="hidden"]')).toHaveValue("");
  });

  it("carries the node's placementId through as a hidden, read-only field", async () => {
    vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: ACTIVE_WIDGET, whereUsed: NO_WHERE_USED });
    const { container } = render(
      <WidgetEmbedNodeView {...fakeNodeViewProps({ widgetEntryId: "w1", placementId: "placement-xyz" })} />,
    );
    await screen.findByText("Hero text");

    const hidden = container.querySelector('input[type="hidden"]');
    expect(hidden).toHaveValue("placement-xyz");
  });
});

// Direct tests for the two units pulled out of `WidgetEmbedNodeView` in the complexity pass
// (cyc 12/cog 10 -> 6/3) — extracted to top-level so they're testable on their own, not just
// through the parent's existing coverage above.
describe("widgetTypeLabel", () => {
  it("returns '' for null or undefined widget (still loading, or unresolvable)", () => {
    expect(widgetTypeLabel({ widget: null })).toBe("");
    expect(widgetTypeLabel({ widget: undefined })).toBe("");
  });

  it("resolves the WIDGET_TYPE_OPTIONS label for a known widgetType", () => {
    expect(widgetTypeLabel({ widget: ACTIVE_WIDGET })).toBe("Text");
  });

  it("falls back to the raw widgetType string when it isn't in WIDGET_TYPE_OPTIONS", () => {
    expect(widgetTypeLabel({ widget: { ...ACTIVE_WIDGET, widgetType: "retired-type" as unknown as typeof ACTIVE_WIDGET.widgetType } })).toBe(
      "retired-type",
    );
  });
});

describe("WidgetEmbedStatus", () => {
  it("renders the loading notice when widget is undefined", () => {
    render(<WidgetEmbedStatus widget={undefined} isBroken={false} typeLabel="" />);
    expect(screen.getByText("Loading widget…")).toBeInTheDocument();
  });

  it("renders the broken label, with the last-known title if one resolved before breaking", () => {
    render(<WidgetEmbedStatus widget={ACTIVE_WIDGET} isBroken={true} typeLabel="Text" />);
    expect(screen.getByText(/Widget unavailable \(Hero text\)/)).toBeInTheDocument();
  });

  it("renders the broken label with no title suffix when widget is null", () => {
    render(<WidgetEmbedStatus widget={null} isBroken={true} typeLabel="" />);
    const label = screen.getByRole("img", { name: "Broken widget reference" });
    expect(label).toHaveTextContent(/^⚠ Widget unavailable$/);
  });

  it("renders the resolved title and type label when not broken", () => {
    render(<WidgetEmbedStatus widget={ACTIVE_WIDGET} isBroken={false} typeLabel="Text" />);
    expect(screen.getByText("Hero text")).toBeInTheDocument();
    expect(screen.getByText("(Text)")).toBeInTheDocument();
  });

  it("rejects a resolved status with no widget using the invariant error", () => {
    expect(() => render(<WidgetEmbedStatus widget={null} isBroken={false} typeLabel="Text" />))
      .toThrowError(new Error("widget embed is marked resolved but has no widget"));
  });
});

describe("WidgetEmbed — real @tiptap/core Editor integration", () => {
  function newEditor() {
    return new Editor({ extensions: [StarterKit, WidgetEmbed], content: "<p>hello</p>" });
  }

  it("addCommands: insertWidgetEmbed inserts a widgetEmbed node carrying exactly the given attrs", () => {
    const editor = newEditor();
    try {
      const applied = editor.commands.insertWidgetEmbed({ placementId: "p1", widgetEntryId: "w1" });
      expect(applied).toBe(true);

      const json = editor.getJSON();
      const embedNode = json.content?.find((n) => n.type === "widgetEmbed");
      expect(embedNode?.attrs).toEqual({ placementId: "p1", widgetEntryId: "w1", cssClass: null, htmlAttributes: null, content: null });
    } finally {
      editor.destroy();
    }
  });

  it("addAttributes: placementId, widgetEntryId, cssClass, htmlAttributes and content all default to null when omitted", () => {
    const editor = newEditor();
    try {
      editor.commands.insertContent({ type: "widgetEmbed" });
      const json = editor.getJSON();
      const embedNode = json.content?.find((n) => n.type === "widgetEmbed");
      expect(embedNode?.attrs).toEqual({ placementId: null, widgetEntryId: null, cssClass: null, htmlAttributes: null, content: null });
    } finally {
      editor.destroy();
    }
  });

  it("renderHTML/parseHTML round-trip: serializing to HTML and re-parsing preserves the node and its attrs", () => {
    const editor = newEditor();
    try {
      editor.commands.insertWidgetEmbed({ placementId: "p2", widgetEntryId: "w2" });
      const html = editor.getHTML();
      expect(html).toContain("data-widget-embed");

      const reparsed = newEditor();
      try {
        reparsed.commands.setContent(html);
        const embedNode = reparsed.getJSON().content?.find((n) => n.type === "widgetEmbed");
        expect(embedNode?.attrs).toEqual({ placementId: "p2", widgetEntryId: "w2", cssClass: null, htmlAttributes: null, content: null });
      } finally {
        reparsed.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  it("addAttributes: cssClass/htmlAttributes round-trip through renderHTML/parseHTML when set (D5)", () => {
    const editor = newEditor();
    try {
      editor.commands.insertContent({
        type: "widgetEmbed",
        attrs: { placementId: "p3", widgetEntryId: "w3", cssClass: "hero", htmlAttributes: 'data-kui="x"' },
      });
      const html = editor.getHTML();

      const reparsed = newEditor();
      try {
        reparsed.commands.setContent(html);
        const embedNode = reparsed.getJSON().content?.find((n) => n.type === "widgetEmbed");
        expect(embedNode?.attrs).toEqual({ placementId: "p3", widgetEntryId: "w3", cssClass: "hero", htmlAttributes: 'data-kui="x"', content: null });
      } finally {
        reparsed.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  // 2026-09-14: same defect as the media embed (q4 visual QA) — `insertContent` left the new atom
  // selected, so the next insert replaced it. See `lib/block-atom-insert.ts`.
  function widgetEntryIds(editor: Editor) {
    return (editor.getJSON().content ?? []).filter((n) => n.type === "widgetEmbed").map((n) => n.attrs?.widgetEntryId);
  }

  it("two inserts in a row produce two widgetEmbed nodes in order, with a text cursor in a paragraph after the second", () => {
    const editor = new Editor({ extensions: [StarterKit, WidgetEmbed], content: "<p></p>" });
    try {
      editor.commands.setTextSelection(1);
      editor.commands.insertWidgetEmbed({ placementId: "p1", widgetEntryId: "w1" });
      editor.commands.insertWidgetEmbed({ placementId: "p2", widgetEntryId: "w2" });

      expect(widgetEntryIds(editor)).toEqual(["w1", "w2"]);
      expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
      expect(editor.state.selection.$from.index(0)).toBe(2);
    } finally {
      editor.destroy();
    }
  });

  it("with an existing widgetEmbed SELECTED, inserting adds the new node after it instead of replacing it", () => {
    const editor = new Editor({
      extensions: [StarterKit, WidgetEmbed],
      content: { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "p1", widgetEntryId: "w1" } }, { type: "paragraph" }] },
    });
    try {
      editor.commands.setNodeSelection(0);
      editor.commands.insertWidgetEmbed({ placementId: "p2", widgetEntryId: "w2" });

      expect(widgetEntryIds(editor)).toEqual(["w1", "w2"]);
    } finally {
      editor.destroy();
    }
  });
});

describe("WidgetEmbedInsertControl", () => {
  it("renders nothing when there is no editor yet", () => {
    const { container } = render(<WidgetEmbedInsertControl editor={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("inserting an existing widget calls editor.commands.insertWidgetEmbed with a freshly minted placementId and the chosen widgetEntryId", async () => {
    const uuid = vi.fn().mockReturnValueOnce("11111111-1111-4111-8111-111111111111").mockReturnValueOnce("22222222-2222-4222-8222-222222222222");
    vi.stubGlobal("crypto", { randomUUID: uuid });
    const user = userEvent.setup();
    const insertWidgetEmbed = vi.fn().mockReturnValue(true);
    const fakeEditor = { commands: { insertWidgetEmbed } };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ widgets: [{ ...ACTIVE_WIDGET, id: "w9", title: "Reusable text" }] }), { status: 200 })),
      ),
    );

    render(<WidgetEmbedInsertControl editor={fakeEditor} />);
    await user.click(screen.getByRole("button", { name: "Insert widget" }));

    const combobox = await screen.findByRole("combobox", { name: /existing text widgets/i });
    await user.click(combobox);
    await user.click(screen.getByRole("option", { name: "Reusable text" }));
    await user.click(screen.getByRole("button", { name: "Use this widget" }));

    await waitFor(() => expect(insertWidgetEmbed).toHaveBeenCalledTimes(1));
    const [attrs] = insertWidgetEmbed.mock.calls[0] as [{ placementId: string; widgetEntryId: string }];
    expect(attrs.widgetEntryId).toBe("w9");
    expect(attrs.placementId).toBeTruthy();
    expect(typeof attrs.placementId).toBe("string");
    await user.click(screen.getByRole("button", { name: "Insert widget" }));
    await user.click(await screen.findByRole("combobox", { name: /existing text widgets/i }));
    await user.click(screen.getByRole("option", { name: "Reusable text" }));
    await user.click(screen.getByRole("button", { name: "Use this widget" }));
    await waitFor(() => expect(insertWidgetEmbed).toHaveBeenCalledTimes(2));
    expect(insertWidgetEmbed.mock.calls[1][0].placementId).not.toBe(attrs.placementId);
    expect(uuid).toHaveBeenCalledTimes(2);
    expect(insertWidgetEmbed.mock.calls.map(([attrs]) => attrs.placementId)).toEqual([
      "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222",
    ]);

  });

  it("mints a Date.now()+Math.random placementId when crypto.randomUUID is unavailable", async () => {
    vi.stubGlobal("crypto", {});
    const user = userEvent.setup();
    const insertWidgetEmbed = vi.fn().mockReturnValue(true);
    const fakeEditor = { commands: { insertWidgetEmbed } };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ widgets: [{ ...ACTIVE_WIDGET, id: "w10", title: "Another text widget" }] }), { status: 200 })),
      ),
    );

    render(<WidgetEmbedInsertControl editor={fakeEditor} />);
    await user.click(screen.getByRole("button", { name: "Insert widget" }));
    const combobox = await screen.findByRole("combobox", { name: /existing text widgets/i });
    await user.click(combobox);
    await user.click(screen.getByRole("option", { name: "Another text widget" }));
    await user.click(screen.getByRole("button", { name: "Use this widget" }));

    await waitFor(() => expect(insertWidgetEmbed).toHaveBeenCalledTimes(1));
    const [attrs] = insertWidgetEmbed.mock.calls[0] as [{ placementId: string }];
    expect(attrs.placementId).toMatch(/^placement-\d+-[a-z0-9]+$/);
    await user.click(screen.getByRole("button", { name: "Insert widget" }));
    await user.click(await screen.findByRole("combobox", { name: /existing text widgets/i }));
    await user.click(screen.getByRole("option", { name: "Another text widget" }));
    await user.click(screen.getByRole("button", { name: "Use this widget" }));
    await waitFor(() => expect(insertWidgetEmbed).toHaveBeenCalledTimes(2));
    expect(insertWidgetEmbed.mock.calls[1][0].placementId).not.toBe(attrs.placementId);

  });
});

describe("WidgetEmbed mounted node view", () => {
  it("Change updates the editor document and resolved widget while preserving placement identity", async () => {
    const replacement = { ...ACTIVE_WIDGET, id: "w2", title: "Replacement widget" };
    vi.spyOn(widgetsApi, "getWidget").mockImplementation(async ({ id }) => ({ widget: id === "w2" ? replacement : ACTIVE_WIDGET, whereUsed: NO_WHERE_USED }));
    vi.spyOn(widgetsApi, "listWidgets").mockResolvedValue({ widgets: [replacement] });
    const editor = new Editor({ extensions: [StarterKit, WidgetEmbed], content: { type: "doc", content: [
      { type: "widgetEmbed", attrs: { placementId: "p1", widgetEntryId: "w1" } }, { type: "paragraph" },
    ] } });
    const mounted = render(<EditorContent editor={editor} />);
    try {
      const user = userEvent.setup();
      await screen.findByText("Hero text");
      await user.click(screen.getByRole("button", { name: "Change" }));
      await user.click(await screen.findByRole("combobox", { name: /existing text widgets/i }));
      await user.click(screen.getByRole("option", { name: "Replacement widget" }));
      await user.click(screen.getByRole("button", { name: "Use this widget" }));
      expect(editor.getJSON().content?.find((node) => node.type === "widgetEmbed")?.attrs).toEqual({
        placementId: "p1", widgetEntryId: "w2", cssClass: null, htmlAttributes: null, content: null,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(await screen.findByText("Replacement widget")).toBeInTheDocument();
      expect(screen.queryByText("Hero text")).not.toBeInTheDocument();
    } finally { mounted.unmount(); editor.destroy(); }
  });
});

it("saves edited media content only on the placement after selecting a custom override", async () => {
  const user = userEvent.setup();
  const updateAttributes = vi.fn();
  const mediaWidget = {
    ...ACTIVE_WIDGET, title: "Photo grid", widgetType: "media" as const,
    config: { mode: "media", items: [], layout: "grid", columns: 3 },
  };
  vi.spyOn(widgetsApi, "getWidget").mockResolvedValue({ widget: mediaWidget, whereUsed: NO_WHERE_USED });
  vi.spyOn(mediaApi, "listMedia").mockResolvedValue({ media: [] });
  render(<WidgetEmbedNodeView {...fakeNodeViewProps({ placementId: "spot-7", widgetEntryId: "w1" }, { updateAttributes })} />);
  await screen.findByText("Photo grid");
  await user.click(screen.getByRole("button", { name: "Style" }));

  expect(screen.getByRole("radio", { name: "Use the widget's content" })).toBeChecked();
  expect(screen.queryByLabelText("Columns")).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Custom for this post" }));
  expect(screen.getByRole("radio", { name: "Custom for this post" })).toBeChecked();
  const columns = screen.getByLabelText("Columns");
  expect(columns).toHaveValue(3);
  // A controlled number input re-clamps after every keystroke (clear -> 1, then "14" -> 6),
  // so deliver the finished value the way a spinner or paste does.
  fireEvent.change(columns, { target: { value: "4" } });
  expect(columns).toHaveValue(4);
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(updateAttributes).toHaveBeenCalledExactlyOnceWith({
    cssClass: null, htmlAttributes: null,
    content: { mode: "media", items: [], layout: "grid", columns: 4 },
  });
  expect(mediaWidget.config.columns).toBe(3);
  expect(screen.queryByRole("dialog")).toBeNull();
});
