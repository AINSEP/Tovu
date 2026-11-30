import assert from "node:assert/strict";
import test from "node:test";
import { packagedDesktopRequest } from "../../e2e/support/run-packaged-desktop.mjs";

test("packaged launcher routes strict registry requests without accepting partial selection or reporter overrides", () => {
  const env = { TOVU_E2E_DESKTOP_APP: "/download with spaces/Tovu.app", TOVU_DESKTOP_E2E_APP: "/wrong/Tovu.app" };
  const request = packagedDesktopRequest({ args: ["--registry"], env });
  assert.deepEqual(request.args, ["--import", "tsx", "development/scripts/run-registry-journeys.ts", "packaged-desktop"]);
  assert.equal(request.env.TOVU_DESKTOP_E2E_APP, env.TOVU_E2E_DESKTOP_APP);
  for (const args of [["--registry", "smoke"], ["--registry", "--update-snapshots"], ["--reporter=list", "--registry"]]) {
    assert.throws(() => packagedDesktopRequest({ args, env }), /registry.*filters/i);
  }
  assert.throws(() => packagedDesktopRequest({ args: ["--registry"], env: {} }), /TOVU_E2E_DESKTOP_APP/);
  assert.equal(env.TOVU_DESKTOP_E2E_APP, "/wrong/Tovu.app");
});

test("ordinary packaged launcher retains the existing diagnostic command and async loader", () => {
  const request = packagedDesktopRequest({ args: ["smoke.desktop.ts", "--headed"], env: { TOVU_E2E_DESKTOP_APP: "/Tovu.app" } });
  assert.deepEqual(request.args, ["node_modules/@playwright/test/cli.js", "test",
    "--config=development/playwright.desktop-journeys.config.ts", "smoke.desktop.ts", "--headed"]);
  assert.equal(request.env.PLAYWRIGHT_FORCE_ASYNC_LOADER, "1");
});
