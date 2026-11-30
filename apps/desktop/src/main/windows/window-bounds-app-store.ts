import type { DesktopWindowBoundsSettings } from "../../contracts/window-bounds-settings.ts";
import type { WindowBounds } from "@jini-ai/desktop-host/electron/usability";

/** Keep the window's existing ports while routing to its profile-owned app.db singleton. */
export function bindSitesHomeWindowBounds({ settings }: { settings: DesktopWindowBoundsSettings }, _optional = {}) {
  return {
    // boundsPath is the legacy host key, not authority to open a caller-selected database or file.
    readWindowBounds: (_required: { boundsPath: string }, _options = {}) => settings.readWindowBounds({}),
    writeWindowBounds: ({ bounds }: { boundsPath: string; bounds: WindowBounds }, _options = {}) => settings.writeWindowBounds({ bounds }),
  };
}
