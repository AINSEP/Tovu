import type { Editor } from "@tiptap/react";

/** The selection menu subscribes independently, even though the toolbar reads the same marks. */
type BubbleMenuState = { bold: boolean; italic: boolean; underline: boolean; highlight: boolean; link: boolean };

export const BUBBLE_MENU_DEFAULTS: BubbleMenuState = {
  bold: false,
  italic: false,
  underline: false,
  highlight: false,
  link: false,
};

export function probeBubbleMenu({ editor }: { editor: Editor | null }, _optional = {}): BubbleMenuState {
  if (!editor) return BUBBLE_MENU_DEFAULTS;
  return {
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    underline: editor.isActive("underline"),
    highlight: editor.isActive("highlight"),
    link: editor.isActive("link"),
  };
}
