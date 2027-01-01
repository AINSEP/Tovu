import { uniqueId } from "@jini-ai/admin/shell/lib/unique-id";
import { t as translateForWidgetEmbed } from "../app-i18n";
import { useEffect, useState, type ComponentProps } from "react";
import type { NodeViewProps } from "@tiptap/react";

import type { AdminWidget } from "@jini-ai/admin/screens/widgets/api/widgets-api.types";
import { widgetsApi } from "../features/widgets/widgets-host-ports";
import { describeWidgetError } from "./widget-request-error";
import type { MediaEditDialogValue } from "@jini-ai/admin/shell/components/MediaEditDialog/MediaEditDialog.hooks";
import type { WidgetPickerDialog } from "../components/WidgetPickerDialog/WidgetPickerDialog";
import { initialPlacementDraft, placementContentAttr, supportsPlacementContent, type PlacementContentDraft } from "@jini-ai/admin/shell/lib/widget-embed-placement-content";

/**
 * @file State, the widget fetch and handlers for `WidgetEmbedNodeView` (`widget-embed-extension.tsx`),
 * so the node view itself stays markup only — same split `media-embed-extension.hooks.ts` makes for
 * `MediaEmbedNodeView`.
 *
 * **Stale responses are dropped.** A node's `widgetEntryId` changes in place (Change ->
 * `updateAttributes`), and `api.getWidget` takes no abort signal, so a slow response for the
 * PREVIOUS id can settle after the current one. The fetch effect marks its own run stale in its
 * cleanup and ignores a settle (success or failure) from a stale run; before this, whichever
 * response settled last won, and a node could show — or be marked broken by — a widget it no longer
 * pointed at. The request itself still completes; only its result is discarded.
 */

/** Browser insert buttons share bare UUIDs and the legacy prefixed fallback. */
export function newPlacementId(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): string {
  return globalThis.crypto?.randomUUID?.() ?? `placement-${uniqueId()}`;
}

type WidgetPickerDialogProps = ComponentProps<typeof WidgetPickerDialog>;

/** The Change dialog's props, present only while it is open AND a widget has resolved to scope it
 *  to (the dialog is typed to the current widget's own `widgetType`). */
interface WidgetEmbedChangeDialog {
  widgetType: WidgetPickerDialogProps["widgetType"];
  /** Points the node at an existing widget and closes the dialog. */
  onUseExisting: (required: { id: string }, optional?: Record<string, never>) => void;
  /** Creates a widget of the current type, then points the node at it. A failed create alerts the
   *  describable error and leaves the node (and the open dialog) untouched. */
  onCreateNew: (required: { title: string; config: Record<string, unknown> }, optional?: Record<string, never>) => void;
  onCancel: WidgetPickerDialogProps["onCancel"];
}

/** The Style dialog's "Content for this spot" draft — only for media/gallery widgets. */
interface WidgetEmbedPlacementContent extends PlacementContentDraft {
  widgetType: string;
  setCustom: (required: { custom: boolean }, optional?: Record<string, never>) => void;
  setContent: (required: { content: Record<string, unknown> }, optional?: Record<string, never>) => void;
}

/** Everything `WidgetEmbedNodeView` renders from. */
interface WidgetEmbedNodeViewController {
  /** The node's `placementId`, `""` when unset (never the literal `"undefined"`). */
  placementId: string;
  /** `undefined` while loading, `null` when unresolvable (no id, or the fetch failed). */
  widget: AdminWidget | null | undefined;
  /** No id, a failed fetch, or a resolved widget that is not `active`. */
  isBroken: boolean;
  /** The node wrapper's class, with the `--broken` modifier when {@link isBroken}. */
  nodeClassName: string;
  /** The Change button: opens the dialog (which renders only once a widget has resolved). */
  openChange: () => void;
  /** The Remove button: deletes this node from the document. */
  remove: () => void;
  /** Non-`null` exactly when the Change dialog should render — see {@link WidgetEmbedChangeDialog}. */
  changeDialog: WidgetEmbedChangeDialog | null;
  /** The node's current `cssClass`/`htmlAttributes`, seeding the Style dialog (D5) — `alt` is
   *  always `null` since {@link MediaEditDialog} renders with `showAlt={false}` here and never
   *  reads it back. */
  styleInitial: MediaEditDialogValue;
  /** Whether the Style dialog should render — unlike {@link changeDialog}, not gated on the widget
   *  having resolved: styling only touches node attrs, not the referenced widget. */
  styling: boolean;
  /** Opens the Style dialog. */
  openStyle: () => void;
  /** Closes the Style dialog without writing anything. */
  closeStyle: () => void;
  /** Writes the dialog's `cssClass`/`htmlAttributes` onto the node (never `alt`, which this dialog
   *  never exposes) and closes it — same shape as `media-embed-extension.hooks.ts`'s `saveEdit`.
   *  For a media/gallery widget it also writes `content` (the override, or `null` for "Use the
   *  widget's content"); for any other type `content` is left exactly as it was. */
  saveStyle: (value: MediaEditDialogValue, optional?: Record<string, never>) => void;
  /** Non-`null` while the Style dialog is open for a media/gallery widget — the per-placement
   *  content override (mediawidget contract) the dialog renders below the style fields. */
  placementContent: WidgetEmbedPlacementContent | null;
}

/**
 * Owns `WidgetEmbedNodeView`'s resolved widget, broken flag and Change-dialog state, and the handlers
 * that write back into the node through `props.updateAttributes`/`props.deleteNode`.
 *
 * @param props - The TipTap node-view props for one `widgetEmbed` node.
 * @returns See {@link WidgetEmbedNodeViewController}.
 * @complexity O(1) per render; one `api.getWidget` call per `widgetEntryId` change.
 */
export function useWidgetEmbedNodeView(props: NodeViewProps): WidgetEmbedNodeViewController {
  const { widgetEntryId, placementId, cssClass, htmlAttributes } = widgetEmbedAttrs(props.node.attrs);
  const { widget, isBroken } = useResolvedWidget({ widgetEntryId });
  const [changing, setChanging] = useState(false);
  const [styling, setStyling] = useState(false);
  const [placementDraft, setPlacementDraft] = useState<PlacementContentDraft>({ custom: false, content: {} });

  function changeInstance({ newWidgetEntryId }: { newWidgetEntryId: string }, _options = {}) {
    props.updateAttributes({ widgetEntryId: newWidgetEntryId });
    setChanging(false);
  }

  const contentEditable = supportsPlacementContent({ widgetType: widget?.widgetType });

  return {
    placementId,
    widget,
    isBroken,
    nodeClassName: `widget-embed-node${isBroken ? " widget-embed-node--broken" : ""}`,
    openChange: () => setChanging(true),
    remove: () => props.deleteNode(),
    styleInitial: { alt: null, cssClass, htmlAttributes },
    styling,
    openStyle: () => {
      // Re-seeded on every open so Cancel discards an edited override, like the style fields.
      setPlacementDraft(initialPlacementDraft({ attrsContent: props.node.attrs.content, widgetConfig: widget?.config }));
      setStyling(true);
    },
    closeStyle: () => setStyling(false),
    saveStyle: (value, _optional = {}) => {
      props.updateAttributes({
        cssClass: value.cssClass,
        htmlAttributes: value.htmlAttributes,
        ...(contentEditable ? { content: placementContentAttr({ draft: placementDraft }) } : {}),
      });
      setStyling(false);
    },
    placementContent: styling && contentEditable && widget
      ? placementContentController({ widgetType: widget.widgetType, draft: placementDraft, setDraft: setPlacementDraft })
      : null,
    changeDialog: changing && widget
      ? changeDialogController({ widgetType: widget.widgetType, changeInstance, close: () => setChanging(false) })
      : null,
  };
}

/**
 * Reads one `widgetEmbed` node's attributes, normalising absent ones.
 * @param attrs The node's raw TipTap attributes.
 * @returns Ids as strings (`""` when unset, never `"undefined"`); style attrs as string or `null`.
 */
function widgetEmbedAttrs(attrs: NodeViewProps["node"]["attrs"]) {
  return {
    widgetEntryId: String(attrs.widgetEntryId ?? ""),
    placementId: String(attrs.placementId ?? ""),
    cssClass: (attrs.cssClass as string | null | undefined) ?? null,
    htmlAttributes: (attrs.htmlAttributes as string | null | undefined) ?? null,
  };
}

/**
 * Resolves the widget a node points at, dropping stale settles (see this file's header).
 * @param input.widgetEntryId The node's widget id; `""` marks the node broken without fetching.
 * @returns `widget` (`undefined` while loading, `null` when unresolvable) and the broken flag.
 * @complexity One `api.getWidget` call per `widgetEntryId` change.
 */
function useResolvedWidget({ widgetEntryId }: { widgetEntryId: string }, _options = {}): { widget: AdminWidget | null | undefined; isBroken: boolean } {
  const [widget, setWidget] = useState<AdminWidget | null | undefined>(undefined);

  useEffect(() => {
    if (!widgetEntryId) {
      setWidget(null);
      return undefined;
    }
    // Cleared by this run's own cleanup, i.e. as soon as `widgetEntryId` changes or the node view
    // unmounts — see this file's header on why a stale settle must not apply.
    let current = true;
    widgetsApi
      .getWidget({ id: widgetEntryId })
      .then((r) => {
        if (!current) return;
        // A malformed missing widget must settle as broken, as the failed status read did.
        setWidget(r.widget ?? null);
      })
      .catch(() => {
        if (!current) return;
        setWidget(null);
      });
    return () => {
      current = false;
    };
  }, [widgetEntryId]);

  return { widget, isBroken: widget !== undefined && (widget === null || widget.status !== "active") };
}

/** The Style dialog's per-placement content override for a media/gallery widget. */
function placementContentController(
  { widgetType, draft, setDraft }: {
    widgetType: string;
    draft: PlacementContentDraft;
    setDraft: (update: (draft: PlacementContentDraft) => PlacementContentDraft) => void;
  },
): WidgetEmbedPlacementContent {
  return {
    ...draft,
    widgetType,
    setCustom: ({ custom }, _optional = {}) => setDraft((current) => ({ ...current, custom })),
    setContent: ({ content }, _optional = {}) => setDraft((current) => ({ ...current, content })),
  };
}

/** The Change dialog's handlers, scoped to the current widget's own `widgetType`. */
function changeDialogController(
  { widgetType, changeInstance, close }: {
    widgetType: AdminWidget["widgetType"];
    changeInstance: (required: { newWidgetEntryId: string }, optional?: Record<string, never>) => void;
    close: () => void;
  },
): WidgetEmbedChangeDialog {
  return {
    widgetType,
    onUseExisting: ({ id }, _optional = {}) => changeInstance({ newWidgetEntryId: id }),
    onCreateNew: async ({ title, config }, _optional = {}) => {
      try {
        const { widget: created } = await widgetsApi.createWidget({ widgetType, title, config });
        changeInstance({ newWidgetEntryId: created.id });
      } catch (e) {
        // eslint-disable-next-line no-alert -- this controller has no other error surface for the failed create.
        window.alert(describeWidgetError({ e, fallback: "failed to create widget" }));
      }
    },
    onCancel: close,
  };
}

/** Bind this screen's copy to the current locale. */
export function createWidgetEmbedTranslator({ locale }: { locale: string }, _options = {}) {
  return ({ key }: { key: string }, _options = {}): string => translateForWidgetEmbed({ locale, key });
}
