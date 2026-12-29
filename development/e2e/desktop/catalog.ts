import type { Page } from "@playwright/test";
import type { SiteRecord } from "../../../apps/desktop/src/contracts/project.ts";
import { unwrapDesktopIpcReply } from "../../../apps/desktop/src/contracts/desktop-ipc-failure.ts";
import type { RunnerInventoryBridge } from "../../../apps/desktop/src/renderer/runner-api.ts";

/** The sites list exactly as the renderer gets it from main (status, port, origin). */
export async function listSites(win: Page): Promise<readonly SiteRecord[]> {
  const value = await win.evaluate(() =>
    (window as unknown as { tovuRunner: Pick<RunnerInventoryBridge, "listSites"> }).tovuRunner.listSites()
  );
  const sites = unwrapDesktopIpcReply({ value });
  if (!Array.isArray(sites)) throw new Error("Invalid site catalog reply.");
  return sites;
}
