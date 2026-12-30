import { vi } from "vitest";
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

export const installedListFixtures: EngineListFixture[] = [
  { name: "Collection entries", source: "@jini-ai/admin/dist/screens/collections/CollectionEntries.js:42",
    rowSelector: "tbody tr", ready: () => screen.findByRole("table"), view: () => <CollectionEntriesFixture /> },
  { name: "Menu editor items", source: "@jini-ai/admin/dist/screens/menus/MenuItemRow.js:25,37",
    rowSelector: ".jini-menu-item-fields", ready: () => screen.findAllByDisplayValue("Read more"), view: menuEditView },
  { name: "Site plugins", source: "@jini-ai/admin/dist/screens/plugins/PluginRow.js",
    rowSelector: ".jini-plugin-row", ready: () => screen.findAllByRole("listitem", { name: "Studio" }), view: sitePluginsView },
  { name: "Agent plugins", source: "@jini-ai/admin/dist/screens/plugins/AgentPluginRow.js:79,95,98,101",
    rowSelector: ".jini-agent-plugin-row", ready: () => screen.findAllByRole("listitem", { name: "Studio" }), view: agentPluginsView },
  { name: "Skills", source: "@jini-ai/admin/dist/screens/skills/SkillRow.js:9",
    rowSelector: ".jini-agent-plugin-row", ready: () => screen.findByRole("list", { name: "Installed skills" }), view: () => <SkillsFixture /> },
];
