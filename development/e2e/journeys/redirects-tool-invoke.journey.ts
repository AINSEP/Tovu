import type { APIRequestContext, Page } from "@playwright/test";
import { recordToolOutcome } from "../../test-support/record-tool-outcome.js";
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

async function callTool({ request, origin, call }: {
  request: APIRequestContext; origin: string; call: PilotCall;
}): Promise<{ id: string }> {
  const response = await request.post(`${WS_API}/tools/call`, { headers: { origin }, data: call });
  await expectStatus(response, 200, `invoke ${call.toolId} over HTTP`);
  return (await response.json()).data.rule;
}

async function readRule({ request, id }: { request: APIRequestContext; id: string }): Promise<unknown> {
  const response = await request.get(`${WS_API}/redirects/${id}`);
  await expectStatus(response, 200, "read persisted redirect");
  return (await response.json()).data;
}

test("redirect create, Disable and Enable match direct HTTP tool calls with one mutation each", async ({ page, request, journeySite }) => {
  const fromPattern = `/${uniqSlug("redirect-tool-pilot")}`;
  // A second in-memory site lets the agent and rendered form use identical source paths without conflicts.
  // The HTTP comparison uses a separate source path on the same site so Playwright never loads server modules.
  const directPattern = `/${uniqSlug("redirect-tool-http")}`;
  const toTarget = "/redirect-tool-target";
  const calls: PilotCall[] = [];
  const legacy: string[] = [];
  const http = { request, origin: journeySite.adminURL };
  observeWrites({ page, calls, legacy });
  await page.goto("/admin/redirects");
  await page.locator('[data-agent-element="redirects-create-from-pattern"]').fill(fromPattern);
  await page.locator('[data-agent-element="redirects-create-to-target"]').fill(toTarget);
  await page.locator('[data-agent-element="redirects-create-submit"]').click();
  const row = page.getByRole("row").filter({ hasText: fromPattern });
  await expect(row).toBeVisible();
  const create: PilotCall = { toolId: CREATE, input: { fromPattern, toTarget, matchType: "exact", statusCode: 301 } };
  expect(calls).toEqual([create]);
  const direct = await callTool({ ...http, call: { ...create, input: { ...create.input, fromPattern: directPattern } } });
  const listing = await request.get(`${WS_API}/redirects`);
  await expectStatus(listing, 200, "read persisted redirects");
  const saved = (await listing.json()).data.filter((rule: { fromPattern: string }) => rule.fromPattern === fromPattern);
  expect(saved).toHaveLength(1);
  const initial = { fromPattern, toTarget, matchType: "exact", statusCode: 301, status: "active", version: 1 };
  expect(saved[0]).toMatchObject(initial);
  expect(await readRule({ request, id: direct.id })).toMatchObject({ ...initial, fromPattern: directPattern });
  for (const [index, label, status] of [[0, "Disable", "disabled"], [1, "Enable", "active"]] as const) {
    await row.getByRole("button", { name: /Actions for redirect rule/ }).click();
    const settled = page.waitForResponse(response => new URL(response.url()).pathname === `${WS_API}/tools/call`);
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expectStatus(await settled, 200, label);
    await expect(row.getByText(status === "active" ? "Active" : "Disabled", { exact: true })).toBeVisible();
    expect(calls).toHaveLength(index + 2);
    expect(calls.at(-1)).toEqual({ toolId: UPDATE, input: { id: saved[0].id, status } });
    await callTool({ ...http, call: { toolId: UPDATE, input: { id: direct.id, status } } });
    const expected = { fromPattern, toTarget, status, version: index + 2 };
    expect(await readRule({ request, id: saved[0].id })).toMatchObject(expected);
    expect(await readRule({ request, id: direct.id })).toMatchObject({ ...expected, fromPattern: directPattern });
  }
  expect(legacy).toEqual([]);
  recordToolOutcome(CREATE);
  recordToolOutcome(UPDATE);
});
