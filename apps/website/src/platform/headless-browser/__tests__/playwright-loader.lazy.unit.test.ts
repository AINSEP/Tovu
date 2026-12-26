import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import { playwrightModuleLoader } from "../playwright-loader.js";

/** @file Kept apart from `playwright-loader.unit.test.ts`, which imports Playwright itself. */
const playwrightIsLoaded = () => Object.keys(createRequire(import.meta.url).cache).some(file => file.includes("/playwright-core/"));

test("importing the loader does not load Playwright; asking for the browser does", async () => {
  assert.equal(playwrightIsLoaded(), false, "every site server imports this loader at boot, and Playwright costs it about 100 MB");
  const { chromium } = await playwrightModuleLoader.load({ moduleName: "playwright" });
  assert.equal(typeof chromium.launch, "function");
  assert.equal(playwrightIsLoaded(), true);
});
