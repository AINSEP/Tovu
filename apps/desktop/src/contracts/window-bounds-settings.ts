import type { WindowBounds } from "@jini-ai/desktop-host/electron/usability";

/** The profile's single sites-home rectangle; callers cannot select arbitrary persistence keys. */
export interface DesktopWindowBoundsSettings {
  readWindowBounds(required: Record<string, never>, optional?: {}): WindowBounds | null;
  writeWindowBounds(required: { bounds: WindowBounds }, optional?: {}): void;
}
