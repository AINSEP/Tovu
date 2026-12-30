import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { useFetchMutation, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { PackageFilesModal } from "@jini-ai/admin/screens/plugins/PackageFilesModal";
import { EmailActivityTab } from "@jini-ai/admin/screens/email/EmailActivityTab";
import { AlwaysAllowPanel } from "@jini-ai/admin/screens/providers/AlwaysAllowPanel";
import { useAlwaysAllow } from "@jini-ai/admin/screens/providers/hooks/use-always-allow.hooks";
import { createFakeAlwaysAllowPort } from "@/features/providers/hooks/always-allow-dependencies.hooks";
import { createTabHooks } from "@/features/email/__tests__/email-controller.test-helpers";
import { ACTIVITY, BLOCK } from "@/features/email/__tests__/email.test-helpers";
import { CollectionEntries } from "@/features/collections";
import { MenuEditor } from "@/features/menus/menu-editor-panel";
import { defaultMenusPort } from "@/features/menus/menus-host-ports";
import { useWiredMenuEditor } from "@/features/menus/hooks/use-menu-editor.hooks";
import { Plugins } from "@/features/plugins/Plugins";
import { AgentPlugins } from "@/features/plugins/AgentPlugins";
import { defaultPluginsPort } from "@/features/plugins/hooks/plugins-dependencies.hooks";
import { defaultAgentPluginsPort } from "@/features/plugins/hooks/agent-plugins-dependencies.hooks";
import { Skills } from "@/features/skills/SkillsPage";
import { useSkills } from "@/features/skills/skills-host.hooks";
import { defaultAdminLocalePort } from "@/hooks/admin-locale-dependencies.hooks";
import type { EngineListFixture } from "./list-control-names";
import { screen } from "./render-with-jini-kits";

const ids = ["north", "south"];
const stamp = "2026-02-03T10:00:00.000Z";

function CollectionEntriesFixture() {
  return <CollectionEntries contentTypeKey="recipe" useCollectionEntriesHook={() => ({
    contentType: { key: "recipe", workspaceId: "fixture", label: "Recipe", fields: [], status: "active", version: 1 },
    entries: ids.map(id => ({
      id, workspaceId: "fixture", type: "recipe", slug: id, status: "draft", title: "Recipe",
      bodyJson: null, fieldsJson: null, publishedAt: null, createdAt: stamp, updatedAt: stamp, version: 1,
    })),
    error: null, t: ({ key }) => key,
  })} />;
}

function menuEditView() {
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  vi.spyOn(defaultMenusPort, "getMenu").mockResolvedValue({ menu: {
    id: "menu", workspaceId: "fixture", slug: "menu", title: "Site menu", status: "published",
    items: ids.map(id => ({ id, label: "Read more", target: { kind: "url", href: `/${id}` } })),
    locations: [], updatedAt: stamp, version: 1,
  } });
  return <MenuEditor menuId="menu" useMenuEditorHook={useWiredMenuEditor} />;
}

function sitePluginsView() {
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  vi.spyOn(defaultPluginsPort, "listPlugins").mockResolvedValue({ plugins: ids.map(id => ({
    id, name: "Studio", version: "1.0.0", source: "built-in", tier: "tier-3",
    status: "valid", enabled: true, quarantine: null, errors: [], conflicts: [],
  })) });
  return <Plugins tabId="installed" />;
}

function agentPluginsView() {
  vi.spyOn(defaultAdminLocalePort, "loadLanguage").mockResolvedValue("en");
  vi.spyOn(defaultAgentPluginsPort, "listAgentPlugins").mockResolvedValue({ agentPlugins: ids.map(pluginId => ({
    pluginId, displayName: "Studio", description: "Editor add-on", version: "1.0.0",
    mcpServerIds: [], skills: [], keywords: [], enabled: true,
  })) });
  return <AgentPlugins tabId="installed" />;
}

function SkillsFixture() {
  return <Skills useLocaleHook={() => "en"} useSkillsHook={() => useSkills({ port: {
    listSkills: async () => ids.map(id => ({
      toolId: `skill_${id}`, name: `editor-${id}`, description: "Assist editors", enabled: true,
      source: { githubUrl: `https://example.test/skills/${id}`, commit: "abcdef1" },
    })),
    enableSkill: vi.fn(), removeSkill: vi.fn(),
  } })} />;
}

const packageFiles = ids.map(id => ({ relativePath: `${id}/README.md`, content: "Fixture documentation" }));

function PackageFilesFixture() {
  return <PackageFilesModal title="Package files" subtitle="Files from this package" files={packageFiles}
    selectedFile={packageFiles[0] ?? null} onSelectFile={vi.fn()} status={null}
    handlePrefix="fixture-files" t={key => key} onClose={vi.fn()} />;
}

async function showPackageFiles() {
  await userEvent.click(await screen.findByRole("treeitem", { name: "south" }));
  await screen.findAllByText("README.md");
}

const allowPort = createFakeAlwaysAllowPort({
  approvals: ids.map(serverId => ({ serverId, toolName: "read_entry", grantedAt: stamp, grantedByPrincipalId: "fixture" })),
  servers: ids.map(serverId => ({ serverId, label: "Editor" })),
});

function AlwaysAllowFixture() {
  return <AlwaysAllowPanel useAlwaysAllowHook={() => useAlwaysAllow({
    port: allowPort, t: key => key, locale: "en", useFetchQuery, useFetchMutation,
  })} />;
}

function EmailActivityFixture({ part }: { part: "sends" | "blocked" }) {
  const controller = createTabHooks().activity();
  const activity = ids.map(id => ({ ...ACTIVITY, id, recipient: "editor@example.test" }));
  const suppressions = ids.map((id, index) => ({
    ...BLOCK, revision: id, address: "editor@example.test",
    scope: index === 0 ? "all" as const : "bulk" as const,
  }));
  return <EmailActivityTab part={part} locale="en" controller={{ ...controller,
    activity: { ...controller.activity, view: { kind: "loaded", data: { items: activity, nextCursor: null, empty: null, access: "full" } } },
    suppressions: { ...controller.suppressions, view: { kind: "loaded", data: { items: suppressions, nextCursor: null, empty: null } } },
  }} />;
}

export const installedListFixtures: EngineListFixture[] = [
  { name: "Collection entries", source: "@jini-ai/admin/dist/screens/collections/CollectionEntries.js:42",
    rowSelector: "tbody tr", ready: () => screen.findByRole("table"), view: () => <CollectionEntriesFixture /> },
  { name: "Menu editor items", source: "@jini-ai/admin/dist/screens/menus/MenuItemRow.js:25,37",
    rowSelector: ".jini-menu-item-fields", ready: () => screen.findAllByDisplayValue("Read more"), view: menuEditView },
  { name: "Site plugins", source: "@jini-ai/admin/dist/screens/plugins/PluginRow.js:34",
    rowSelector: ".jini-plugin-row", ready: () => screen.findAllByRole("listitem", { name: "Studio" }), view: sitePluginsView },
  { name: "Agent plugins", source: "@jini-ai/admin/dist/screens/plugins/AgentPluginRow.js:79,95,98,101",
    rowSelector: ".jini-agent-plugin-row", ready: () => screen.findAllByRole("listitem", { name: "Studio" }), view: agentPluginsView },
  { name: "Skills", source: "@jini-ai/admin/dist/screens/skills/SkillRow.js:9",
    rowSelector: ".jini-agent-plugin-row", ready: () => screen.findByRole("list", { name: "Installed skills" }), view: () => <SkillsFixture /> },
  { name: "Plugin and skill package files", source: "@jini-ai/ui/dist/features/file-tree/FileTree.js:14",
    rowSelector: '[role="treeitem"][title$="/README.md"]', ready: showPackageFiles, view: () => <PackageFilesFixture /> },
  { name: "Always allow", source: "@jini-ai/admin/dist/screens/providers/AlwaysAllowPanel.js:16",
    rowSelector: "tbody tr", ready: () => screen.findAllByRole("table"), view: () => <AlwaysAllowFixture /> },
  { name: "Recent email sends", source: "@jini-ai/admin/dist/screens/email/EmailActivityTab.js:59",
    rowSelector: ".jini-admin-email-activity", ready: () => screen.findByRole("list"), view: () => <EmailActivityFixture part="sends" /> },
  { name: "Blocked email addresses", source: "@jini-ai/admin/dist/screens/email/EmailActivityTab.js:109",
    rowSelector: ".jini-admin-email-list li", ready: () => screen.findByRole("list"), view: () => <EmailActivityFixture part="blocked" /> },
];
