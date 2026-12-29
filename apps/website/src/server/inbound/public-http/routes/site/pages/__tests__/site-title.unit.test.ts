import assert from "node:assert/strict";
import test from "node:test";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { RouteDeps } from "#src/server/routes/types";
import { LEGACY_SITE_TITLE } from "#src/features/settings/site-title-legacy";
import { htmlEmbedHostDeps, resolveSiteTitleForRender } from "../render-context/site-title.js";

type RenderSession = NonNullable<RouteDeps["pluginExportRender"]>;

test("htmlEmbedHostDeps: an unwired host leaves plugin exports unavailable and omits the time-zone port", () => {
  // w2-213 folded the embed resolver's repository ports into htmlEmbedHostDeps, so the result now also
  // carries the read ports; the two host-optional ports stay absent for an unwired host.
  const result = htmlEmbedHostDeps({ deps: portFake<RouteDeps>({ workspaceId: "embed-workspace" }) });
  assert.equal(result.pluginExports, undefined);
  assert.equal("siteTimeZone" in result, false);
});

test("htmlEmbedHostDeps: a supplied request session is reused without opening a live session", () => {
  const session = portFake<RenderSession>({});
  const deps = portFake<RouteDeps>({
    workspaceId: "embed-workspace",
    pluginExportRender: session,
    pluginExports: { forRender: () => assert.fail("A request session must retain its mode and stylesheet collector") },
  });

  assert.equal(htmlEmbedHostDeps({ deps }).pluginExports, session);
  assert.equal(htmlEmbedHostDeps({ deps }).pluginExports, session);
});

test("htmlEmbedHostDeps: without a request session each render opens a fresh live session", () => {
  const first = portFake<RenderSession>({});
  const second = portFake<RenderSession>({});
  const calls: unknown[] = [];
  const deps = portFake<RouteDeps>({
    workspaceId: "embed-workspace",
    pluginExports: { forRender: (input: { mode: string }) => {
      assert.deepEqual(input, { mode: "live" });
      calls.push(input);
      assert.ok(calls.length <= 2, "Only one session is opened per render");
      return calls.length === 1 ? first : second;
    } },
  });

  assert.equal(htmlEmbedHostDeps({ deps }).pluginExports, first);
  assert.equal(htmlEmbedHostDeps({ deps }).pluginExports, second);
  assert.deepEqual(calls, [{ mode: "live" }, { mode: "live" }]);
});

test("htmlEmbedHostDeps: a request session works without a runtime and preserves the host time-zone port", () => {
  const session = portFake<RenderSession>({});
  const siteTimeZone: NonNullable<RouteDeps["siteTimeZone"]> = {
    resolveTimeZone: async () => "Pacific/Auckland",
  };

  const result = htmlEmbedHostDeps({ deps: portFake<RouteDeps>({ workspaceId: "embed-workspace", pluginExportRender: session, siteTimeZone }) });

  assert.equal(result.pluginExports, session);
  assert.equal(result.siteTimeZone, siteTimeZone);
});

test("a missing workspace title lets the page keep its authored title", async () => {
  const calls: string[] = [];
  const workspaceId = "render-workspace";
  const deps = portFake<RouteDeps>({
    workspaceId,
    siteTitlePreservationStore: { isPending: async ({ workspaceId: id }: { workspaceId: string }) => {
      assert.equal(id, workspaceId);
      calls.push("marker");
      return false;
    } },
    seoDeps: { siteTitle: async ({ workspaceId: id }: { workspaceId: string }) => {
      assert.equal(id, workspaceId);
      calls.push("workspace title");
      return undefined;
    } },
  });

  assert.equal(await resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }), undefined);
  assert.deepEqual(calls, ["marker", "workspace title"]);
});

const markerFailure = new Error("preservation store unavailable");

for (const [mode, isPending] of [
  ["throws", () => { throw markerFailure; }],
  ["rejects", async () => { throw markerFailure; }],
] as const) {
  test(`an authored page gets the legacy title when the preservation read ${mode}`, async () => {
    const deps = portFake<RouteDeps>({
      workspaceId: "render-workspace",
      siteTitlePreservationStore: { isPending },
      seoDeps: { siteTitle: () => assert.fail("An unreadable marker must use the legacy-safe resolver") },
    });

    assert.equal(await resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }), LEGACY_SITE_TITLE);
  });
}
