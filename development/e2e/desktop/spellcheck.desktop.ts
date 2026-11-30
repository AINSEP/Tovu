import { expect, test } from "@playwright/test";
import {
  closeDesktop, launchDesktop, makeSite, openSiteTab, removeScratchTree, scratchDir, startSite,
} from "./_fixtures.js";
import {
  chooseSpellingSuggestion, inspectSpellingMenu, prepareSpellingEditor, spellingEditorValue,
} from "../support/desktop-spellcheck.ts";

const SITE = "journey-spellcheck";
let root: string;
let siteDir: string;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  root = scratchDir("spellcheck-sites");
  siteDir = await makeSite(root, SITE);
});
test.afterAll(() => {
  if (root) removeScratchTree({ root }, {});
});

// The packaged harness uses the bundle's CLI, preload and guest admin. On macOS this exercises
// the native spelling dictionary; no renderer require() or source-only preload bridge is needed.
test("native spellcheck suggestion replaces text in the real guest editor", async () => {
  const launch = await launchDesktop({ trackedSites: [siteDir] });
  const { app, win } = launch;
  try {
    await startSite(win, SITE);
    await openSiteTab(app, win, SITE);
    const guestId = await prepareSpellingEditor({ app });
    await expect.poll(() => spellingEditorValue({ app, guestId })).toBe("teh ");
    await expect.poll(() => inspectSpellingMenu({ app, guestId })).toEqual({ word: "teh", offersThe: true });
    await chooseSpellingSuggestion({ app });
    // Check the edited DOM value as well as the real menu's dictionary suggestion.
    await expect.poll(() => spellingEditorValue({ app, guestId })).toBe("the ");
  } finally {
    await closeDesktop(launch);
  }
});
