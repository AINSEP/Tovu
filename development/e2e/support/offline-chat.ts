import type { Page } from "@playwright/test";

/** The composer needs an available agent even when the journey supplies the entire run.
 * Keep discovery independent of installed CLIs without writing the user's execution settings. */
export async function installOfflineChatInventory(page: Page) {
  const agent = {
    id: "claude", authStatus: "ok", discoveryPending: false,
    defaultModelResolution: { status: "resolved", id: "fixture-model" },
    models: [{ id: "fixture-model", label: "Fixture model" }],
  };
  await page.route(url => url.pathname === "/api/agents", route => route.fulfill({
    json: { agents: [{ ...agent, name: "Claude Code", available: true, supportsTools: true, supportsCustomModel: true }] },
  }));
  await page.route(url => url.pathname === "/api/admin/v1/workspaces/workspace-local/assistant/execution/detect-agents",
    route => route.fulfill({ json: { data: [{ ...agent, label: "Claude Code", installed: true, version: "1.0.0" }] } }));
}
