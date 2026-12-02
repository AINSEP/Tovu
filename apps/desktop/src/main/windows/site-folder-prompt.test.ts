/**
 * @file `site-folder-prompt.ts`: the site-folder picker, driven with a fake `dialog`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { promptForSiteDir } from "./site-folder-prompt.ts";
import type { SiteFolderDialog, SiteFolderDialogOptions } from "./site-folder-prompt.ts";

const ASK = "Pick a folder that already holds a site, or an empty folder to start a new one.";

function fakeDialog(answer: { canceled: boolean; filePaths: string[] }) {
  const asked: SiteFolderDialogOptions[] = [];
  const dialog: SiteFolderDialog = {
    async showOpenDialog(options) {
      asked.push(options);
      return answer;
    },
  };
  return { dialog, asked };
}

test("the picker asks for a folder it may also create, with the folder request", async () => {
  const { dialog, asked } = fakeDialog({ canceled: false, filePaths: ["/Users/me/site"] });
  const chosen = await promptForSiteDir({ dialog, selftest: false });
  assert.equal(chosen, "/Users/me/site");
  assert.deepEqual(asked, [{
    title: "Choose a folder for your Tovu site",
    message: ASK,
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  }]);
});

test("the first of several chosen paths is returned", async () => {
  const { dialog } = fakeDialog({ canceled: false, filePaths: ["/a", "/b", "/c"] });
  assert.equal(await promptForSiteDir({ dialog, selftest: false }), "/a");
});

test("a cancelled dialog returns null even if it carries paths", async () => {
  const { dialog } = fakeDialog({ canceled: true, filePaths: ["/a"] });
  assert.equal(await promptForSiteDir({ dialog, selftest: false }), null);
});

test("an uncancelled dialog with no path returns null", async () => {
  const { dialog } = fakeDialog({ canceled: false, filePaths: [] });
  assert.equal(await promptForSiteDir({ dialog, selftest: false }), null);
});

test("a self-test refuses to show a picker and names the env vars that avoid it", async () => {
  const { dialog, asked } = fakeDialog({ canceled: false, filePaths: ["/a"] });
  await assert.rejects(
    promptForSiteDir({ dialog, selftest: true }),
    { name: "Error", message: "no site dir resolved and TOVU_DESKTOP_SELFTEST=1 cannot show a folder picker — set TOVU_DESKTOP_SITE_DIR(S)." },
  );
  assert.deepEqual(asked, [], "no dialog may open in a self-test");
});

test("a dialog failure propagates unchanged", async () => {
  const dialog: SiteFolderDialog = { showOpenDialog: async () => { throw new Error("no display"); } };
  await assert.rejects(promptForSiteDir({ dialog, selftest: false }), { message: "no display" });
});
