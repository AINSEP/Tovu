import { useCallback } from "react";

import { setPlaygroundRenderTarget } from "@jini-ai/admin/shell/lib/playground-render-target-bus";

/** Canvas registration half of the Dock's render-target handshake.
 * The bus is already a plain module with direct test seams; no extra port is needed.
 */

/** What `usePlaygroundCanvas` hands back to `Playground.tsx`. */
interface PlaygroundCanvasController {
  /** Ref callback for the canvas `<div>` — registers it as the active render target on attach,
   *  clears it on detach. Pass directly as the element's `ref`. */
  registerCanvas: (node: HTMLDivElement | null) => void;
}

/** Stable ref registers on attach and clears on detach, including remounts. */
export function usePlaygroundCanvas(): PlaygroundCanvasController {
  const registerCanvas = useCallback((node: HTMLDivElement | null) => {
    setPlaygroundRenderTarget({ node });
  }, []);

  return { registerCanvas };
}
