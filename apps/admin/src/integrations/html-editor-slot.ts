import { lazy } from "react";
import type { findEditorBlockOpening as FindEditorBlockOpening } from "@jini-ai/canvas/adapters/grapesjs";

/**
 * @file The admin kit's `HtmlEditor` slot without the page builder itself. The kit loads with the
 * admin, so a direct import made every page download the builder before anything showed.
 */

let findOpening: typeof FindEditorBlockOpening | undefined;

/** Called by `html-editor-engine.ts` once the builder has loaded. */
export function bindEditorBlockFinder({ find }: { find: typeof FindEditorBlockOpening }, _optional: Record<string, never> = {}): void {
  findOpening = find;
}

/** Loads the builder the first time a screen renders it; the panel registry's Suspense covers the wait. */
export const HtmlEditor = lazy(() => import("./html-editor-engine"));

/** Finds a block picked in the editor. No editor has loaded means no block was picked: `undefined`. */
export const findEditorBlockOpening: typeof FindEditorBlockOpening = (required, optional = {}) => findOpening?.(required, optional);
