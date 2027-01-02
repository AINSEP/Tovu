import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSISTANT_SUBAGENTS_PATH } from "@jini-ai/cms/admin-http/routes/system/assistant-subagents";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { createDesktopSitePermissionReader, sitePermissionsPath } from "./desktop-site-permissions.ts";

const addressee = { siteDir: "/sites/bakery", name: "Bakery" };
const target = { origin: "http://127.0.0.1:4100", workspaceId: "ws 1", generation: {} };

function reader(reply: () => Response | Promise<Response>, options: { running?: boolean; origin?: string } = {}) {
  const requests: { path: string; init: RequestInit }[] = [];
  const read = createDesktopSitePermissionReader({
    resolveSite: ({ siteDir }) => options.running === false || siteDir !== addressee.siteDir ? undefined : { ...target, ...(options.origin ? { origin: options.origin } : {}) },
    request: async ({ path, init }) => { requests.push({ path, init }); return reply(); },
  });
  return { read, requests };
}

test("the on-screen site's saved switches reach the turn, per-agent choices included", async () => {
  const saved = assistantCliPermissions({ enabled: true, capabilities: { shell: false }, byAgent: { codex: { capabilities: { web: false } } } });
  const { read, requests } = reader(() => Response.json({ ...saved, canEdit: true, permissionMode: "bypass" }));
  assert.deepEqual(await read({ addressee }), saved);
  assert.equal(requests[0]!.path, "/api/admin/v1/workspaces/ws%201/system/assistant-full-cli");
  assert.equal(requests[0]!.init.credentials, "include");
});

test("the path is the admin's own Agent permissions route", () => {
  assert.equal(sitePermissionsPath({ workspaceId: "ws-1" }), ASSISTANT_SUBAGENTS_PATH.replace(":workspaceId", "ws-1"));
});

test("with no website on screen everything stays on and nothing is requested", async () => {
  const { read, requests } = reader(() => assert.fail("nothing to ask"));
  assert.equal(await read({ addressee: null }), true);
  assert.equal(requests.length, 0);
});

test("switches that cannot be read turn native tools off for the turn", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const cases = [
    reader(() => Response.json({}), { running: false }),
    reader(() => new Response("no", { status: 401 })),
    reader(() => Response.json({ enabled: "yes", capabilities: {} })),
    reader(() => new Response("not json")),
    reader(() => { throw new TypeError("connection closed"); }),
    reader(() => Response.json(assistantCliPermissions({ enabled: true })), { origin: "https://example.com" }),
  ];
  for (const { read } of cases) assert.equal(await read({ addressee }), false);
  assert.equal(warn.mock.callCount(), cases.length);
  assert.equal(cases.at(-1)!.requests.length, 0, "a non-loopback origin is never contacted");
});
