import { act, renderHook } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmbedInsertControlTranslator } from "@jini-ai/cms/react/widgets/EmbedInsertControl/EmbedInsertControl.hooks";
import { t as translateForEmbedInsertControl } from "@jini-ai/admin/shell/components/shared-components-i18n";
import { useEmbedInsertControl, type EmbedEditor } from "../EmbedInsertControl/EmbedInsertControl.hooks";

/**
 * @file `useEmbedInsertControl` — the menu/dialog visibility state and the two pinned
 * `useWidgetAddControl` instances `EmbedInsertControl.tsx` delegates to, driven directly here with
 * `renderHook` rather than through a full component render. First test file for this logic —
 * `EmbedInsertControl` had none before this refactor pass, flat or split. Complements
 * `EmbedInsertControl.unit.test.tsx`, which covers the same behavior indirectly through the
 * rendered component; this file isolates the state machine itself, the same split
 * `SeeMore.hooks.unit.test.tsx`/`MediaPickerDialog.hooks.unit.test.tsx` use for their components.
 */

function fakeEditor(): EmbedEditor {
  return {
    commands: {
      insertMediaEmbed: vi.fn().mockReturnValue(true),
      insertWidgetEmbed: vi.fn().mockReturnValue(true),
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useEmbedInsertControl — visibility flags", () => {
  it("starts with the menu, widget mode, and media picker all closed", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: fakeEditor() }));
    expect(result.current.open).toBe(false);
    expect(result.current.widgetMode).toBe(false);
    expect(result.current.mediaPicking).toBe(false);
  });

  it("each setter flips only its own flag", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: fakeEditor() }));

    act(() => result.current.setOpen(true));
    expect(result.current).toMatchObject({ open: true, widgetMode: false, mediaPicking: false });

    act(() => result.current.setWidgetMode(true));
    expect(result.current).toMatchObject({ open: true, widgetMode: true, mediaPicking: false });

    act(() => result.current.setMediaPicking(true));
    expect(result.current).toMatchObject({ open: true, widgetMode: true, mediaPicking: true });
  });
});

describe("useEmbedInsertControl — insertWidget", () => {
  it("calls editor.commands.insertWidgetEmbed with the given widgetEntryId and a non-empty placementId", () => {
    const editor = fakeEditor();
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.insertWidget({ widgetEntryId: "w1" }));

    expect(editor.commands.insertWidgetEmbed).toHaveBeenCalledTimes(1);
    const [attrs] = vi.mocked(editor.commands.insertWidgetEmbed).mock.calls[0];
    expect(attrs.widgetEntryId).toBe("w1");
    expect(attrs.placementId).toBeTruthy();
  });

  it("mints a different placementId on each call", () => {
    const editor = fakeEditor();
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.insertWidget({ widgetEntryId: "w1" }));
    act(() => result.current.insertWidget({ widgetEntryId: "w2" }));

    const calls = vi.mocked(editor.commands.insertWidgetEmbed).mock.calls;
    expect(calls[0][0].placementId).not.toBe(calls[1][0].placementId);
  });

  it("is a safe no-op when editor is null — never throws", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: null }));
    expect(() => act(() => result.current.insertWidget({ widgetEntryId: "w1" }))).not.toThrow();
  });

  it("falls back to the timestamp+random placementId when crypto.randomUUID is unavailable", () => {
    // jsdom always implements crypto.randomUUID, so this fallback (a browser too old to have it)
    // is otherwise never exercised — stub it away for this one test only.
    vi.stubGlobal("crypto", {});
    const editor = fakeEditor();
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.insertWidget({ widgetEntryId: "w1" }));

    const [attrs] = vi.mocked(editor.commands.insertWidgetEmbed).mock.calls[0];
    expect(attrs.placementId).toMatch(/^placement-\d+-[a-z0-9]+$/);
  });
});

describe("useEmbedInsertControl — formControl / menuControl are independent pinned useWidgetAddControl instances", () => {
  it("both start with no pickerType and no error", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: fakeEditor() }));
    expect(result.current.formControl.pickerType).toBeNull();
    expect(result.current.menuControl.pickerType).toBeNull();
    expect(result.current.formControl.error).toBeNull();
    expect(result.current.menuControl.error).toBeNull();
  });

  it("setting formControl's pickerType does not affect menuControl — two genuinely separate hook instances", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: fakeEditor() }));

    act(() => result.current.formControl.setPickerType({ next: "contact-form" }));

    expect(result.current.formControl.pickerType).toBe("contact-form");
    expect(result.current.menuControl.pickerType).toBeNull();
  });

  it("setting menuControl's pickerType does not affect formControl", () => {
    const { result } = renderHook(() => useEmbedInsertControl({ editor: fakeEditor() }));

    act(() => result.current.menuControl.setPickerType({ next: "menu" }));

    expect(result.current.menuControl.pickerType).toBe("menu");
    expect(result.current.formControl.pickerType).toBeNull();
  });

  it("formControl.handleUseExisting resolves through insertWidget into editor.commands.insertWidgetEmbed and clears pickerType", async () => {
    const editor = fakeEditor();
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.formControl.setPickerType({ next: "contact-form" }));
    await act(async () => {
      await result.current.formControl.handleUseExisting({ widgetInstanceId: "cf1" });
    });

    expect(editor.commands.insertWidgetEmbed).toHaveBeenCalledWith(expect.objectContaining({ widgetEntryId: "cf1" }));
    expect(result.current.formControl.pickerType).toBeNull();
  });

  it("an editor that rejects the widget command surfaces 'not placed' in that control's error slot, not a silent success", async () => {
    const editor = fakeEditor();
    vi.mocked(editor.commands.insertWidgetEmbed).mockReturnValue(false);
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.formControl.setPickerType({ next: "contact-form" }));
    await act(async () => {
      await result.current.formControl.handleUseExisting({ widgetInstanceId: "cf1" });
    });

    expect(editor.commands.insertWidgetEmbed).toHaveBeenCalledWith(expect.objectContaining({ widgetEntryId: "cf1" }));
    expect(result.current.formControl.error).toBe("The editor could not insert the widget here. Choose another position.");
    expect(result.current.menuControl.error).toBeNull();
  });

  it("a rejected insertWidget throws for its direct caller (the Widget... flow) instead of returning normally", () => {
    const editor = fakeEditor();
    vi.mocked(editor.commands.insertWidgetEmbed).mockReturnValue(false);
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    expect(() => result.current.insertWidget({ widgetEntryId: "w1" })).toThrow("the editor could not place the widget at the cursor");
  });

  it("menuControl.handleUseExisting resolves independently of formControl", async () => {
    const editor = fakeEditor();
    const { result } = renderHook(() => useEmbedInsertControl({ editor }));

    act(() => result.current.menuControl.setPickerType({ next: "menu" }));
    await act(async () => {
      await result.current.menuControl.handleUseExisting({ widgetInstanceId: "m1" });
    });

    expect(editor.commands.insertWidgetEmbed).toHaveBeenCalledWith(expect.objectContaining({ widgetEntryId: "m1" }));
    expect(result.current.menuControl.pickerType).toBeNull();
    expect(result.current.formControl.pickerType).toBeNull();
  });
});

it("routes widget creation through an injected widgetPort and embeds the created widget", async () => {
  const editor = fakeEditor();
  const createWidget = vi.fn(async () => ({ widget: { id: "wid-new" } as never }));
  const widgetPort = { listWidgets: vi.fn(async () => ({ widgets: [] })), createWidget };
  const { result } = renderHook(() => useEmbedInsertControl({ editor }, { widgetPort, mintPlacementId: () => "pl-1" }));

  act(() => result.current.formControl.setPickerType({ next: "contact-form" }));
  await act(async () => {
    await result.current.formControl.handleCreateNew({ title: "Signup", config: { a: 1 } });
  });

  expect(createWidget).toHaveBeenCalledExactlyOnceWith({ widgetType: "contact-form", title: "Signup", config: { a: 1 } });
  expect(editor.commands.insertWidgetEmbed).toHaveBeenCalledExactlyOnceWith({ widgetEntryId: "wid-new", placementId: "pl-1" });
});

it("binds embed control copy to the caller's locale and keeps an unknown key readable", () => {
  const translate = createEmbedInsertControlTranslator({ locale: "es", translate: translateForEmbedInsertControl });
  expect(translate({ key: "Media" })).toBe("Multimedia");
  expect(translate({ key: "Choose sample embed" })).toBe("Choose sample embed");
});
