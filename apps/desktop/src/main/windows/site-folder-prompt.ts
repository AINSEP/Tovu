/**
 * @file The "which folder holds your site?" picker, extracted from `main.ts` so its decisions — the
 * self-test refusal, the folder request, and what a cancel
 * returns — are verified without Electron. `main.ts` passes Electron's `dialog` in.
 */

/** The native folder-dialog options this picker asks for. */
interface SiteFolderDialogOptions {
  title: string;
  message: string;
  buttonLabel: string;
  properties: Array<"openDirectory" | "createDirectory">;
}

/** The slice of Electron's `dialog` the picker uses. */
interface SiteFolderDialog {
  showOpenDialog(options: SiteFolderDialogOptions): Promise<{ canceled: boolean; filePaths: string[] }>;
}

const ASK_MESSAGE = "Pick a folder that already holds a site, or an empty folder to start a new one.";

/**
 * Ask the user which folder holds their site. Cancelling returns `null`.
 *
 * `createDirectory` is on because the natural gesture for a new site is to make a folder from
 * inside the dialog; an empty one gets `tovu init`.
 *
 * @param dialog Electron's `dialog`, or a fake.
 * @param selftest `TOVU_DESKTOP_SELFTEST=1`: no picker may be shown.
 * @returns the chosen folder, or `null` when the dialog was cancelled or returned no path.
 * @throws Error when `selftest` is set.
 * @complexity O(1) beyond the dialog itself.
 */
async function promptForSiteDir(
  { dialog, selftest }: { dialog: SiteFolderDialog; selftest: boolean },
  _optional = {},
): Promise<string | null> {
  // A modal dialog in a headless self-test would block forever with nothing to click it. Fail with
  // the reason instead, so an unattended run reports rather than hangs.
  if (selftest) {
    throw new Error("no site dir resolved and TOVU_DESKTOP_SELFTEST=1 cannot show a folder picker — set TOVU_DESKTOP_SITE_DIR(S).");
  }
  const result = await dialog.showOpenDialog({
    title: "Choose a folder for your Tovu site",
    message: ASK_MESSAGE,
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  });
  const [folder] = result.filePaths;
  return result.canceled || folder === undefined ? null : folder; // An empty list means no folder was chosen.
}

export { promptForSiteDir };
export type { SiteFolderDialog, SiteFolderDialogOptions };
