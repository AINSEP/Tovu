import assert from "node:assert/strict";
import test from "node:test";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import { mountAdminJsonRoute } from "../admin-json-route-ports.js";
import { createAdminJsonRoutePorts } from "../admin-request-ports.js";
import { fakeAdminApp, listen } from "./fixtures/port-harness.js";
import type { AdminJsonRouteMountOptions } from "../admin-request-ports.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * rv1123l T6: `deferMissingPrincipal` lets a sessionless request reach `parse`; `sessionCredentialOnly`
 * must refuse every non-session credential before parse. Together the deferral would skip the
 * credential gate, so the combination is refused at registration; each alone still mounts.
 */
type Deps = { workspaceId: string; authorize: (input: unknown) => Promise<{ allowed: boolean; reason: string }> };
const deps: Deps = { workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) };
const gate = { message: "Sessions only.", permission: "probe.write" };
const spec = defineJsonRoute<{ label: string }, { echo: string }, Deps, { id: string }>({
  method: "post", path: "/api/admin/v1/workspaces/:workspaceId/combined",
  parse: ({ body }) => ok({ value: { label: (body as { message: string }).message } }),
  handle: async ({ input }) => ok({ value: { echo: input.label } }),
});

test("deferMissingPrincipal + sessionCredentialOnly is refused at registration", () => {
  assert.throws(() => mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app: fakeAdminApp(), spec: spec as never, deps }, { deferMissingPrincipal: true, sessionCredentialOnly: gate }), /deferMissingPrincipal.*sessionCredentialOnly/);
  assert.throws(() => createAdminJsonRoutePorts({ deferMissingPrincipal: true, sessionCredentialOnly: gate }), /deferMissingPrincipal.*sessionCredentialOnly/);
});

test("each option alone still mounts", () => {
  assert.doesNotThrow(() => mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app: fakeAdminApp(), spec: spec as never, deps }, { deferMissingPrincipal: true }));
  assert.doesNotThrow(() => mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app: fakeAdminApp(), spec: spec as never, deps }, { sessionCredentialOnly: gate }));
  assert.doesNotThrow(() => mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app: fakeAdminApp(), spec: spec as never, deps }, { deferMissingPrincipal: false, sessionCredentialOnly: gate }));
});

const standaloneOptions: ReadonlyArray<{ name: string; options: AdminJsonRouteMountOptions }> = [
  { name: "deferMissingPrincipal", options: { deferMissingPrincipal: true } },
  { name: "sessionCredentialOnly", options: { sessionCredentialOnly: gate } },
  { name: "sessionCredentialOnly with explicit false deferral", options: { deferMissingPrincipal: false, sessionCredentialOnly: gate } },
];

for (const { name, options } of standaloneOptions) {
  test(`${name} alone parses each request and returns the handler's JSON`, async (t) => {
    const app = fakeAdminApp();
    mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app, spec, deps }, options);
    const server = await listen({ app });
    t.after(server.close);
    for (const message of ["first request", "second request"]) {
      assert.deepEqual(await server.call("/api/admin/v1/workspaces/local/combined", {
        method: "POST", headers: { "x-kind": "session" }, body: JSON.stringify({ message }),
      }), { status: 200, body: { echo: message } });
    }
  });
}
