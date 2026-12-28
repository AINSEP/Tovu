import Youtube from "@tiptap/extension-youtube";

/** Keep the MIT extension's default schema. The public renderer ignores its stored
 * width and height because the theme supplies the responsive box. */
export const videoEmbedExtension = Youtube;

/** Link to the original video from the editor preview without loading another iframe. */
export function videoWatchLink({ id }: { id: string }, _options = {}): string {
  return `https://www.youtube.com/watch?v=${id}`;
}
