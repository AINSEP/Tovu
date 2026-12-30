import assert from "node:assert/strict";
import test from "node:test";
import type { ToolDescriptor } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { dynamicToolCatalog } from "../../../../assistant/__tests__/dynamic-tool-catalog.fixture.js";
import { createDaemonSiteTools } from "../agent-daemon-site-tools.js";
import { createScopeToolRegistry } from "../agent-daemon-scope-tools.js";

const requestsByTool: Record<string, string> = {
  "admin.prepare_site_owner_setup": "Set up a new site so I can pick its first owner's password.",
  "admin.open_user_password_reset": "Bring up the password reset dialog for our editor.",
  "admin.request_policy_permission_removal": "Take the write grant out of this access policy.",
  "admin.prepare_api_key_principal": "Set up an API key account for the build server.",
  "admin.choose_working_folder": "Open the folder picker so I can choose the project directory.",
  "admin.capture_screenshot": "Show me a picture of the admin screen as it looks now.",
  "admin.set_agent_personal_mcp": "Turn off the tool servers from my local assistant’s own configuration.",
  "admin.publish_content": "Bring up the publish dialog so I can review the waiting changes myself.",
  "agent_plugin_memory_read": "What has this open plugin saved about earlier work?",
  "chat.cancel_run": "Stop generating this answer.",
  "chat.get_state": "Is the chat busy and what's in the message box?",
  "chat.reset_conversation": "Reset this chat pane without deleting the saved thread.",
  "chat.send_message": "Send the draft in the chat composer now.",
  "chat.select_agent": "Switch the chat to a different assistant.",
  "chat.set_draft": "Prepare a draft chat message and leave it unsent.",
  "chat.set_working_directory": "Which project folder should this chat work in? Change that folder.",
  "chat_settings_get": "Which model and permissions is this conversation currently using?",
  "content_draft_resolve": "Bring back the unsaved draft the editor recovered.",
  "content_draft_state": "Can you tell whether there's a recovered draft of this article?",
  "content_locate": "Find where this sentence occurs in the editor and identify its section.",
  "get_page_context": "Which editor is open and what item is selected?",
  "navigation.list": "Which admin pages can I go to?",
  "navigation.open": "Open the row for this entry directly on its admin screen.",
  "page.batch": "Do these browser steps in sequence with one request.",
  "page.clear": "Empty the input box for me.",
  "page.click": "Press that button in the admin.",
  "page.context": "Where am I right now and which row did I pick?",
  "page.drag": "Drag this item from its handle to the other position.",
  "page.fill": "Put my text in that field.",
  "page.find_elements": "What inputs and buttons are available on this screen?",
  "page.go_back": "Go back to the previous screen.",
  "page.highlight": "Point out the control with an outline.",
  "page.hover": "Hover over the icon to reveal its tooltip.",
  "page.navigate": "Take me to another admin screen.",
  "page.press_key": "Press Escape to close what's open.",
  "page.query": "Find the interface element whose label is Help.",
  "page.read_text": "Read the visible words inside this panel.",
  "page.screenshot": "Take a screenshot of one part of this page.",
  "page.scroll": "Scroll down a bit without choosing anything.",
  "page.scroll_to": "Bring the button into view without pressing it.",
  "page.select_option": "Choose a different item in the dropdown menu.",
  "page.set_checked": "Tick this checkbox for me.",
  "page.upload_file": "Pick an attachment in this file input.",
  "page.wait_for": "Wait until the save indicator disappears.",
  "site_transfer_context": "Which backups are listed on the export screen?",
  "site_transfer_update": "Change how long the next export stays available.",
};

function discoveryFixture(_required = {}, _optional = {}) {
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  });
  const { registry } = createScopeToolRegistry({
    env: { TOVU_SITE_CALLBACK_ORIGIN: "http://localhost" }, siteToolToken: "",
    routeDeps: { workspaceId: "discovery", toolAttemptAuditSink: createInMemoryToolAttemptAuditSink() },
    surfaceExchanges, readSnapshot: () => undefined, contextFor: () => ({}),
    execute: async () => { throw new Error("Discovery must never execute a tool."); },
  });
  const wire: { tools: ToolDescriptor[] } = { tools: [] };
  const site = createDaemonSiteTools({
    baseUrl: "http://localhost", token: "", contextFor: () => ({}), localRegistry: registry,
  }, { fetch: async () => Response.json(wire) });
  const runId = "discovery";
  const search = (query: string) => site.withRun({
    runId, fn: () => site.catalog.search({ query }, { limit: 5 }).map(({ id }) => id),
  });
  return { registry, site, wire, runId, search };
}

test("a natural request finds each tool actually registered in the daemon", async (t) => {
  const { registry, site, runId, search } = discoveryFixture();
  await site.start({ runId, principalId: "owner" });
  t.after(() => site.finish({ runId }));
  const tools = registry.list({});
  const missing = tools.filter(({ id }) => !Object.hasOwn(requestsByTool, id)).map(({ id }) => id);
  assert.deepEqual(missing, [], "add a natural question when a daemon tool is added");
  const failures = tools.flatMap(({ id }) => {
    const request = requestsByTool[id];
    assert.ok(request, "every dynamic tool has an operator request");
    const hits = search(request);
    return hits.includes(id) ? [] : [`${id}: ${hits.join(", ")}`];
  });
  assert.deepEqual(failures, []);
});

test("plain words find newly installed and federated tools whose names are camel-cased", async (t) => {
  const { site, wire, runId, search } = discoveryFixture();
  await site.start({ runId, principalId: "owner" });
  t.after(() => site.finish({ runId }));
  const dynamic = [
    { id: "plugin_calendar__createBookingSlot", description: "Schedules the record.", query: "Booking slot scheduling, please." },
    { id: "mcp__warehouse-desk__getInventoryLevels", description: "Read the current values.", query: "Inventory levels, please." },
  ];
  for (const { id, query } of dynamic) assert.ok(!search(query).includes(id), "the dynamic tool is absent before the refresh");
  wire.tools.push(...dynamic.map(({ id, description }) => ({ id, description, readOnly: true })));
  await site.refreshTools({ runId });
  const missing = dynamic.filter(({ id, query }) => !search(query).includes(id)).map(({ id }) => id);
  assert.deepEqual(missing, []);
  wire.tools.length = 0;
  await site.refreshTools({ runId });
  for (const { id, query } of dynamic) assert.ok(!search(query).includes(id), `${id} was removed from the live roster`);
});

const extensionRequests: Record<string, string> = {
  agent_plugin_ui_ux_design: "Help me settle on colors and type for a consistent interface.",
  agent_plugin_ui_ux_design__memory_read: "What does UI/UX Design already know about this account?",
  agent_plugin_ui_ux_design__memory_write: "Have UI/UX Design remember this layout preference for the account.",
  skill_release_handoff: "What checklist do we follow when handing off a release?",
  plugin_capability_word_count: "How long would it take to read this article?",
  p_ui_ux_design__countBookedSeats: "How many booked seats are there?",
  mcp__inventory__getStock: "Can you tell me what we have in stock for this item?",
  skill_meeting_brief: "Help me prep an agenda and review what we agreed last time.",
};

test("every extension registered through the site is searchable from the current run", async t => {
  const { registry, installAnotherSkill } = await dynamicToolCatalog({ t });
  const { site, wire, runId, search } = discoveryFixture();
  wire.tools = [...registry.list({})];
  await site.start({ runId, principalId: "owner" });
  t.after(() => site.finish({ runId }));
  const meetingRequest = extensionRequests.skill_meeting_brief;
  assert.ok(meetingRequest, "the meeting skill has an operator request");
  assert.ok(!search(meetingRequest).includes("skill_meeting_brief"), "the skill is absent before it is installed");
  await installAnotherSkill();
  wire.tools = [...registry.list({})];
  await site.refreshTools({ runId });

  const failures = wire.tools.flatMap(({ id, description }) => {
    const ask = extensionRequests[id];
    if (!ask) return [id + ": add an operator request for the registered extension"];
    assert.ok(!description?.toLowerCase().includes(ask.toLowerCase()), id);
    const hits = search(ask);
    return hits.includes(id) ? [] : [id + ": " + hits.join(", ")];
  });
  assert.deepEqual(failures, []);
});
