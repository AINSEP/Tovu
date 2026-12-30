import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { ConsentOverviewTab } from "@jini-ai/admin/screens/consent/ConsentOverviewTab";
import { createFakeDashboardPort } from "@jini-ai/admin/screens/dashboard/hooks/fake-dashboard-port";
import { createFakeRecentServerErrorsPort } from "@jini-ai/admin/screens/observability/hooks/recent-server-errors-dependencies.hooks";
import { createFakeSourceConfigDependencies, type SourceConfigItem } from "@jini-ai/ui";
import { RoutinesMount } from "@jini-ai/admin/screens/routines/RoutinesMount";
import { useRoutinesController } from "@jini-ai/admin/screens/routines/Routines.hooks";
import type { RoutinesApi } from "@jini-ai/admin/screens/routines/routines-api";
import { useRoutineSchedulePicker } from "@/features/routines/routine-schedule-picker";
import { useConversationLinkBuilder } from "@/features/routines/use-conversation-deep-link";
import { t as routinesText, UNAVAILABLE_KEY } from "@/features/routines/routines-i18n";
import { routinesKit } from "@/integrations/jini-kits";
import { Dashboard } from "@/features/dashboard";
import { defaultDashboardPort } from "@/features/dashboard/hooks/dashboard-dependencies.hooks";
import { DatabasePanel } from "@/features/database/database-panel";
import { databaseApi } from "@/features/database/api/database-api";
import { Observability } from "@/features/observability";
import { SourceControl } from "@/features/source-control/source-control-panel";
import { ExternalMcpSettingsPanel } from "@/features/settings/ExternalMcpSettingsPanel";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { defaultAdminLocalePort } from "@/hooks/admin-locale-dependencies.hooks";
import type { EngineListFixture } from "./list-control-names";
import { screen } from "./render-with-jini-kits";

const ids = ["north", "south"];
const stamp = "2026-02-03T10:00:00.000Z";
const t = (key: string) => key;

function dashboardView() {
  const posts = ids.map(id => ({ id, title: "Welcome", slug: id, kind: "post", status: "published", updatedAt: stamp }));
  const port = createFakeDashboardPort({ posts });
  for (const [method, implementation] of Object.entries(port) as [keyof typeof port, (typeof port)[keyof typeof port]][]) {
    vi.spyOn(defaultDashboardPort, method).mockImplementation(implementation);
  }
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  return <Dashboard />;
}

async function showDashboardActivity() {
  const toggle = await screen.findByRole("button", { name: "Recently updated" });
  if (toggle.getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
  await screen.findAllByRole("link", { name: "Welcome" });
}

function databaseTimelineView() {
  vi.spyOn(databaseApi, "getDatabaseTimeline").mockResolvedValue({ items: ids.map(id => ({
    id, kind: "restore-point-created", createdAt: stamp, restorePointId: id, outcome: "success",
  })), nextCursor: null });
  vi.spyOn(databaseApi, "getDatabaseSchemaState").mockResolvedValue({
    status: "in-sync", siteMeta: { version: 1, tag: "fixture" }, runtime: { version: 1, tag: "fixture" },
  });
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  return <DatabasePanel tabId="timeline" useAdminLocaleHook={() => "en"} />;
}

function RecentErrorsFixture() {
  return <Observability tabId="errors" useObservabilityStatusHook={() => ({ status: { enabled: false, serviceName: null }, error: null, t, locale: "en" })}
    useQueriesTabHook={() => ({ visible: false, readOnly: true })} useRecentServerErrorsHook={() => ({
      rows: ids.map(key => ({
        key, when: "Feb 3, 2026, 10:00 AM", at: stamp, firstWhen: null, firstAt: null, source: "server", scope: null,
        summary: "Could not load content", message: "Could not load content", segments: [{ text: "Could not load content" }],
        count: 1, copyText: "Could not load content",
      })),
      logs: { entries: [], matched: 2, buffered: 2, truncated: false, capturing: true }, loading: false, error: null,
      refresh: vi.fn(), clipboard: createFakeRecentServerErrorsPort(), t,
    })} />;
}

function ConsentBlockersFixture() {
  return <ConsentOverviewTab liveEnabled={false} hasUnpublished readinessError={null} t={t} readiness={{
    ready: false, enabled: false,
    blockingProblems: [
      { code: "PRIVACY_LINK_REQUIRED", field: "privacyPolicyUrl", message: "Link a privacy page." },
      { code: "REGION_MODE_REQUIRED", field: "regionMode", message: "Choose a region mode." },
    ],
    declarations: [], warnings: [], truncated: false, limitations: [],
  }} />;
}

function SourceControlFixture() {
  return <SourceControl useAdminLocaleHook={() => "en"} useSourceControlCredentialsHook={() => ({
    rows: ids.map(providerId => ({
      providerId, token: "", values: {}, saved: undefined, saving: false, readyToSave: false, error: null,
      info: { id: providerId, label: providerId, listed: true, tokenField: "token", fields: [], tokenPageUrl: "", scopeGuidanceKey: "" },
    })),
    loadError: null, providersNotice: null, t, setToken: vi.fn(), setField: vi.fn(), save: vi.fn(async () => {}),
  })} />;
}

function revealDetails(row: HTMLElement) {
  if (row instanceof HTMLDetailsElement) row.open = true;
}

const routinesApi: RoutinesApi = {
  list: async () => ({ state: "ready", routines: ids.map(id => ({
    id, name: "Morning digest", prompt: "Summarize", schedule: { kind: "daily", time: "09:00", timezone: "UTC" },
    target: { mode: "create_each_run" }, skillId: null, agentId: null, model: null, creatorId: "fixture",
    enabled: true, nextRunAt: 3, revision: 1, createdAt: 1, updatedAt: 2, lastRun: null,
  })) }),
  create: vi.fn(), update: vi.fn(), remove: vi.fn(),
};

const routinesFocus = { subscribe: () => () => {} };
const routinesTimers = { setInterval: () => 1, clearInterval: () => {} };

function RoutinesFixture() {
  return <RoutinesMount t={routinesText} unavailableKeys={UNAVAILABLE_KEY}
    desktopNoticeKey="Routines run only while Tovu desktop is open and your computer is awake."
    useAdminLocaleHook={() => "en"} kit={routinesKit} releaseEnabled theme="light" visible
    useSchedulePicker={useRoutineSchedulePicker} useConversationDeepLink={useConversationLinkBuilder}
    useRoutinesController={({ visible }) => useRoutinesController({
      api: routinesApi, visible, focus: routinesFocus, timers: routinesTimers,
    })} />;
}

function externalMcpView() {
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  vi.spyOn(integrationsApi, "getExternalMcpAdmissions").mockRejectedValue(new Error("Fixture has no running assistant"));
  const dependencies = createFakeSourceConfigDependencies<SourceConfigItem>({
    sources: ids.map(id => ({ id, label: "Editor", enabled: true, fields: { transport: "stdio", command: "fixture" } })),
    createSource: ({ fields }) => ({ id: "fixture", fields }),
  });
  return <ExternalMcpSettingsPanel dependencies={dependencies} />;
}

export const operationsListFixtures: EngineListFixture[] = [
  { name: "Recent dashboard activity", source: "@jini-ai/admin/dist/screens/dashboard/Dashboard.js:29",
    rowSelector: ".jini-dash-activity-row", ready: showDashboardActivity, view: dashboardView },
  { name: "Database timeline", source: "@jini-ai/admin/dist/screens/database/Database.js:106",
    rowSelector: "tbody tr", ready: () => screen.findByRole("table"), view: databaseTimelineView },
  { name: "Recent server errors", source: "@jini-ai/admin/dist/screens/observability/recent-errors-panel.js:37",
    rowSelector: ".jini-observability-error", ready: () => screen.findByRole("region", { name: "Recent server errors" }), view: () => <RecentErrorsFixture /> },
  { name: "Cookie consent blockers", source: "@jini-ai/admin/dist/screens/consent/ConsentOverviewTab.js:14",
    rowSelector: '[aria-labelledby="consent-blockers-title"] li', ready: () => screen.findByRole("region", { name: "Before you turn it on" }),
    view: () => <ConsentBlockersFixture /> },
  { name: "Source-control providers", source: "@jini-ai/devops/dist/source-control/react/ProvidersTab.js:164",
    rowSelector: "details.source-control-row", ready: () => screen.findByRole("heading", { name: "Connect north" }),
    view: () => <SourceControlFixture />, exposeRow: revealDetails },
  { name: "Routines", source: "@jini-ai/admin/dist/screens/routines/Routines.js:15",
    rowSelector: "tbody tr", ready: () => screen.findByRole("table"), view: () => <RoutinesFixture /> },
  { name: "External MCP servers", source: "@jini-ai/ui/dist/features/source-config-list/react/components/SourceConfigItemCard.js:59,64,76",
    rowSelector: ".jini-ui-source-config-item-card", ready: () => screen.findAllByTestId("source-config-item-card"), view: externalMcpView },
];
