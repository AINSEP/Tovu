/** A refused sign-in handoff keeps the site's own reason in the recorded error. */
import assert from "node:assert/strict";
import test from "node:test";
import { openSignInInBrowser } from "./main/windows/sign-in-browser-handoff.ts";

test("a refused handoff records the status and the site's reason", async () => {
  const records: string[] = [];
  const offered: string[] = [];
  await openSignInInBrowser({
    url: "http://127.0.0.1:4567/api/admin/v1/sign-in",
    fetch: async () => new Response(JSON.stringify({ error: "This is not a sign-in link.", code: "VALIDATION_ERROR" }), { status: 400 }),
    openExternal: () => assert.fail("nothing to open"),
    reporter: { record: ({ error }) => { records.push((error as Error).message); return { errorId: "ERR-0000-0000-0000-0001" }; } },
    offerRecovery: async ({ errorId }) => { offered.push(errorId); },
  });
  assert.deepEqual(records, ["The site refused the sign-in handoff (HTTP 400): VALIDATION_ERROR: This is not a sign-in link."]);
  assert.deepEqual(offered, ["ERR-0000-0000-0000-0001"]);
});
