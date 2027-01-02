import { afterEach, expect, it, vi } from "vitest";
import { defaultSiteUpdatePort } from "../hooks/site-update-port.hooks";

afterEach(() => vi.unstubAllGlobals());

// The shared Trash route answers 404 for a post or an image ("not a kind the Trash can hold").
it.each([
  ["post", "DELETE", /\/posts\/x1$/],
  ["media", "POST", /\/media\/x1\/trash$/],
  ["menu", "POST", /\/trash\/items$/],
])("moves a removed %s to Trash through a route that accepts it", async (entityType, method, path) => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  await defaultSiteUpdatePort.trash({ entityType, entityId: "x1" });
  const [url, init] = fetch.mock.calls[0]!;
  expect(String(url)).toMatch(path);
  expect(init?.method).toBe(method);
});
