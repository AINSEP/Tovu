import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function packagedDesktopRequest({ args, env }, _optional = {}) {
  // Translate the public npm-script variable into the existing desktop harness contract.
  const appPath = env.TOVU_E2E_DESKTOP_APP;
  if (!appPath?.trim()) throw new Error("Set TOVU_E2E_DESKTOP_APP to the packaged Tovu.app or its executable");
  const registry = args.includes("--registry");
  if (registry && args.length !== 1) throw new Error("Packaged registry refuses additional filters, reporters and snapshot updates; pass only --registry.");
  return { args: registry ? ["--import", "tsx", "development/scripts/run-registry-journeys.ts", "packaged-desktop"]
    : ["node_modules/@playwright/test/cli.js", "test", "--config=development/playwright.desktop-journeys.config.ts", ...args],
    // Node 24.2's synchronous loader breaks CommonJS cycles (nodejs/node#58515).
    // Playwright's existing async loader supports the same harness without changing Node.
    env: { ...env, TOVU_DESKTOP_E2E_APP: appPath, PLAYWRIGHT_FORCE_ASYNC_LOADER: "1" } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const request = packagedDesktopRequest({ args: process.argv.slice(2), env: process.env });
  const result = spawnSync(process.execPath, request.args, { stdio: "inherit", env: request.env });
  if (result.error) throw result.error;
  process.exitCode = result.signal ? 1 : result.status ?? 1;
}
