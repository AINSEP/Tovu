import { useEffect } from "react";
import type { DesktopSiteScreen } from "../contracts/project.js";
import { runnerInventoryBridge, type BridgeLookup } from "./runner-api.js";

export function useDesktopSiteScreen({ id, surface }: DesktopSiteScreen,
  { getBridge = runnerInventoryBridge }: { getBridge?: BridgeLookup<"reportDesktopSiteScreen"> } = {},
): void {
  useEffect(() => {
    void getBridge()?.reportDesktopSiteScreen?.({ id, surface }).catch(error => {
      console.error("[tovu-desktop] report desktop site screen", error);
    });
  }, [getBridge, id, surface]);
}
