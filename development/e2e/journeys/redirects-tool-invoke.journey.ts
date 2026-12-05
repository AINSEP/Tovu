import type { Page } from "@playwright/test";
import { createRouteIncidentReporter } from "../../../apps/website/src/server/__tests__/helpers/route-incident-reporter.js";
import { createRouteDeps } from "../../../apps/website/src/server/runtime/composition/app.js";
import { createAssistantByokModule } from "../../../apps/website/src/server/runtime/composition/modules/assistant-byok.js";
import { expect, expectStatus, test, uniqSlug, WS_API } from "./_fixtures.js";

const CREATE = "redirects_create";
const UPDATE = "redirects_update";
type PilotCall = { toolId: typeof CREATE | typeof UPDATE; input: Record<string, unknown> };

function observeWrites({ page, calls, legacy }: { page: Page; calls: PilotCall[]; legacy: string[] }): void {
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path === `${WS_API}/tools/call`) calls.push(request.postDataJSON());
    if (path.startsWith(`${WS_API}/redirects`) && request.method() !== "GET") {
      legacy.push(`${request.method()} ${path}`);
    }
  });
}

function agentFixture(_required: Record<string, never> = {}) {
  // A second in-memory site lets the agent and rendered form use identical source paths without conflicts.
  const deps = createRouteDeps();
  deps.authorize = async ({ permission }) => ({ allowed: permission === "admin.redirects.manage", reason: "journey grant" });
  const { errors } = createRouteIncidentReporter();
  const { toolSurface } = createAssistantByokModule({ routeDeps: deps, reporter: errors.reporter });
  const dispatch = async ({ toolId, input }: PilotCall): Promise<{ id: string }> => {
    const result = await toolSurface.executor.execute({ toolId, input, run: { id: "journey-direct-agent" }, principal: { id: "journey-agent" } });
    expect(result.status).toBe("completed");
    return (result.output as { rule: { id: string } }).rule;
  };
  return { deps, dispatch };
}

test("redirect create, Disable and Enable match direct agent calls with one mutation each", async ({ page, request }) => {
  const fromPattern = `/${uniqSlug("redirect-tool-pilot")}`;
  const toTarget = "/redirect-tool-target";
  const calls: PilotCall[] = [];
  const agent = agentFixture();
  const legacy: string[] = [];
  observeWrites({ page, calls, legacy });
  await page.goto("/admin/redirects");
  await page.locator('[data-agent-element="redirects-create-from-pattern"]').fill(fromPattern);
  await page.locator('[data-agent-element="redirects-create-to-target"]').fill(toTarget);
  await page.locator('[data-agent-element="redirects-create-submit"]').click();
  const row = page.getByRole("row").filter({ hasText: fromPattern });
  await expect(row).toBeVisible();
  const create: PilotCall = { toolId: CREATE, input: { fromPattern, toTarget, matchType: "exact", statusCode: 301 } };
  expect(calls).toEqual([create]);
  const direct = await agent.dispatch(create);
  const listing = await request.get(`${WS_API}/redirects`);
  await expectStatus(listing, 200, "read persisted redirects");
  const saved = (await listing.json()).data.filter((rule: { fromPattern: string }) => rule.fromPattern === fromPattern);
  expect(saved).toHaveLength(1);
  const initial = { fromPattern, toTarget, matchType: "exact", statusCode: 301, status: "active", version: 1 };
  expect(saved[0]).toMatchObject(initial);
  expect(await agent.deps.redirectRepo.findById({ workspaceId: agent.deps.workspaceId, id: direct.id })).toMatchObject(initial);
  for (const [index, label, status] of [[0, "Disable", "disabled"], [1, "Enable", "active"]] as const) {
    await row.getByRole("button", { name: /Actions for redirect rule/ }).click();
    const settled = page.waitForResponse(response => new URL(response.url()).pathname === `${WS_API}/tools/call`);
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expectStatus(await settled, 200, label);
    await expect(row.getByText(status === "active" ? "Active" : "Disabled", { exact: true })).toBeVisible();
    expect(calls).toHaveLength(index + 2);
    expect(calls.at(-1)).toEqual({ toolId: UPDATE, input: { id: saved[0].id, status } });
    await agent.dispatch({ toolId: UPDATE, input: { id: direct.id, status } });
    const browserRead = await request.get(`${WS_API}/redirects/${saved[0].id}`);
    await expectStatus(browserRead, 200, "read updated redirect");
    const agentRead = await agent.deps.redirectRepo.findById({ workspaceId: agent.deps.workspaceId, id: direct.id });
    expect((await browserRead.json()).data).toMatchObject({ fromPattern, toTarget, status, version: index + 2 });
    expect(agentRead).toMatchObject({ fromPattern, toTarget, status, version: index + 2 });
  }
  expect(legacy).toEqual([]);
});
