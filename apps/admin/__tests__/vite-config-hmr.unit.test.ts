import { expect, test, vi } from "vitest";
import type { Plugin, UserConfig } from "vite";

import config from "../vite.config";

// Read the real config without loading a second Vite/esbuild service inside vitest.
vi.mock("vite", () => ({ defineConfig: (options: unknown) => options }));
vi.mock("@vitejs/plugin-react", () => ({ default: () => ({ name: "test-react" }) }));

/** Runs the real dev-port plugin's `config` hook the way Vite does, with CLI options merged in. */
function hmrFor(user: UserConfig) {
  const plugin = (config.plugins as Plugin[]).find((entry) => entry.name === "tovu:admin-dev-port-define");
  const hook = plugin?.config as (input: UserConfig, env: unknown) => UserConfig;
  return hook(user, {}).server?.hmr;
}

// The page can be served through the API process; a socket that went through it too would drop on
// every API restart, and Vite would reload the page and lose the open chat.
test("the HMR socket connects straight to the dev server, on the port it binds", () => {
  expect(hmrFor({ server: config.server })).toMatchObject({ host: "localhost", clientPort: config.server?.port });
});

test("a --port override moves the HMR socket with it", () => {
  expect(hmrFor({ server: { port: 7811 } })).toMatchObject({ clientPort: 7811 });
});
