import { findEditorBlockOpening, InteractiveHtmlEditor } from "@jini-ai/canvas/adapters/grapesjs";
import { bindEditorBlockFinder } from "./html-editor-slot";

/**
 * @file The visual page builder behind the admin kit's `HtmlEditor` slot. It is about 1.5 MB, so
 * `html-editor-slot.ts` imports this file only when a screen shows that editor.
 */
bindEditorBlockFinder({ find: findEditorBlockOpening });

export default InteractiveHtmlEditor;
