import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { OidcLoginDeps } from "@jini-ai/user-management/member-login/oidc-login";
import { originFixture } from "#src/features/member-login/__tests__/fixtures";
import { memberOidcRequestPorts, type MemberOidcRouteDeps } from "../oidc-deps.js";

test("request ports defer protocol and callback-scope reads and observe replacement adapters", async () => {
  let reads = 0;
  let protocol = portFake<OidcLoginDeps>({ origin: originFixture() });
  const deps = { members: { workspaceId: "ws" }, get protocol() { reads++; return protocol; } } as MemberOidcRouteDeps;
  const req = { params: { providerId: "google" } } as unknown as Request;
  const ports = memberOidcRequestPorts({ req, deps, cookieName: "binding" });
  assert.equal(reads, 0, "constructing callback dependencies must not read the protocol");
  assert.equal(typeof ports.callbackUrl, "function");
  assert.match(await ports.callbackUrl(), /\/api\/members\/v1\/workspaces\/ws\/oidc\/google\/callback$/);
  assert.equal(reads, 1, "only invoking the cookie-scope reader resolves the configured origin");
  protocol = portFake<OidcLoginDeps>({});
  assert.equal(ports.readProtocol(), protocol, "authentication uses the current protocol adapter");
  assert.equal(reads, 2);
});
