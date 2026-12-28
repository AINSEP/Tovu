import Youtube from "@tiptap/extension-youtube";

/** Keep the MIT extension's default schema. The public renderer ignores its stored
 * width and height because the theme supplies the responsive box.
 *
 * YouTube (2026-08-11, coordinator MSG #1 licensing sweep — confirmed MIT) — inline defaults
 * kept (no `.configure()`): `render.ts`'s `"youtube"` case ignores the node's own stored
 * `width`/`height` anyway (a responsive CSS box replaces them), so there is nothing this
 * config would change that the public render would ever see. */
export const videoEmbedExtension = Youtube;

/** Link to the original video from the editor preview without loading another iframe. */
export function videoWatchLink({ id }: { id: string }, _options = {}): string {
  return `https://www.youtube.com/watch?v=${id}`;
}
