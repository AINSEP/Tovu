import assert from "node:assert/strict";
import test from "node:test";
import { readOidcCallbackParams } from "@jini-ai/user-management/member-login/oidc-request";
import { MemberOidcCancelled } from "../oidc-deps.js";

/** Tovu maps the protocol's cancellation port to its own public sign-in error location.
 * Generic query shape and cap cases moved to Jini's oidc-callback-params.test.ts. */
test("access_denied is the cancelled outcome even without a code", () => {
  assert.throws(() => readOidcCallbackParams({ query: { error: "access_denied" }, cancelled: () => new MemberOidcCancelled() }),
    (error: unknown) => error instanceof MemberOidcCancelled);
});
