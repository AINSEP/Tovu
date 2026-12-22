import assert from "node:assert/strict";
import test from "node:test";
import { pinSitePlan } from "../support/bug-pin-site-plan.js";

// bug#7906: a cold site's server admits only requests naming its own address. The preview server
// forwards its own Host header, so every sign-in and admin call through it was answered 403.
test("a cold site serves the admin from the real server's own address, with no preview server", () => {
  assert.deepEqual(pinSitePlan({ pinApi: true, warm: false, outboundTestOrigins: [] }),
    { serveAdminFromApi: true, targets: ["api"] });
  assert.deepEqual(pinSitePlan({ pinApi: true, warm: false, outboundTestOrigins: ["http://127.0.0.1:4100"] }),
    { serveAdminFromApi: true, targets: ["api-site-import"] });
});

test("the shared warm site keeps its preview server", () => {
  assert.deepEqual(pinSitePlan({ pinApi: true, warm: true, outboundTestOrigins: [] }),
    { serveAdminFromApi: false, targets: ["pin-api", "admin"] });
});

test("an API-down site serves only the preview, so nothing listens behind it", () => {
  assert.deepEqual(pinSitePlan({ pinApi: false, warm: false, outboundTestOrigins: [] }),
    { serveAdminFromApi: false, targets: ["admin"] });
});
