import type { Editor } from "@tiptap/react";
import { probeBubbleMenu } from "../bubble-menu/bubble-menu-state";

/** The selection's text-style marks, each with its pre-mount default. */
function textStyleSnapshot({ editor }: { editor: Editor }) {
  return {
    color: (editor.getAttributes("textStyle").color as string | undefined) ?? null,
    backgroundColor: (editor.getAttributes("textStyle").backgroundColor as string | undefined) ?? null,
    fontFamily: (editor.getAttributes("textStyle").fontFamily as string | undefined) ?? "",
    fontSize: (editor.getAttributes("textStyle").fontSize as string | undefined) ?? "",
    lineHeight: (editor.getAttributes("textStyle").lineHeight as string | undefined) ?? "",
  };
}

function toolbarSnapshot({ editor }: { editor: Editor }, _optional = {}) {
  return {
    ...probeBubbleMenu({ editor }),
    strike: editor.isActive("strike"),
    subscript: editor.isActive("subscript"),
    superscript: editor.isActive("superscript"),
    code: editor.isActive("code"),
    h1: editor.isActive("heading", { level: 1 }),
    h2: editor.isActive("heading", { level: 2 }),
    h3: editor.isActive("heading", { level: 3 }),
    bullet: editor.isActive("bulletList"),
    ordered: editor.isActive("orderedList"),
    taskList: editor.isActive("taskList"),
    quote: editor.isActive("blockquote"),
    codeBlock: editor.isActive("codeBlock"),
    codeBlockLanguage: (editor.getAttributes("codeBlock").language as string | undefined) ?? "plaintext",
    alignLeft: editor.isActive({ textAlign: "left" }),
    alignCenter: editor.isActive({ textAlign: "center" }),
    alignRight: editor.isActive({ textAlign: "right" }),
    alignJustify: editor.isActive({ textAlign: "justify" }),
    ...textStyleSnapshot({ editor }),
    canUndo: editor.can().undo(),
    canRedo: editor.can().redo(),
    characterCount: editor.storage.characterCount?.characters() ?? 0,
  };
}

export type ToolbarState = ReturnType<typeof toolbarSnapshot>;

/** `editor === null` defaults — every field's fallback from before TipTap mounts, unchanged from
 *  the old inline selector's own `?? <default>` values. Exported only for the characterization
 *  test's field-by-field diff. */
export const TOOLBAR_DEFAULTS: ToolbarState = {
  bold: false,
  italic: false,
  strike: false,
  underline: false,
  highlight: false,
  subscript: false,
  superscript: false,
  code: false,
  link: false,
  h1: false,
  h2: false,
  h3: false,
  bullet: false,
  ordered: false,
  taskList: false,
  quote: false,
  codeBlock: false,
  codeBlockLanguage: "plaintext",
  alignLeft: false,
  alignCenter: false,
  alignRight: false,
  alignJustify: false,
  color: null,
  backgroundColor: null,
  fontFamily: "",
  fontSize: "",
  lineHeight: "",
  canUndo: false,
  canRedo: false,
  characterCount: 0,
};

/** One snapshot per toolbar subscription; the selection menu retains its own subscription. */
export function probeToolbar({ editor }: { editor: Editor | null }, _optional = {}): ToolbarState {
  return editor ? toolbarSnapshot({ editor }) : TOOLBAR_DEFAULTS;
}
