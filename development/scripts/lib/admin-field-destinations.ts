type Destination = { screenId: string; tab?: string };
type Placement = readonly [component: RegExp, destinations: readonly Destination[]];

function panel(screenId: string, tab?: string): Destination {
  return { screenId, ...(tab === undefined ? {} : { tab }) };
}

// Shared controls live below the route registry. These placements describe where the components
// mount. Every field label and handle comes from the component's existing declaration.
const placements: readonly Placement[] = [
  [/^host\/features\/ai-assistant\/AiAssistant/, [panel("ai-assistant", "visitor")]],
  [/^host\/features\/collections\//, [panel("collections")]],
  [/^host\/features\/posts\//, [panel("posts"), panel("pages")]],
  [/^host\/features\/settings\/AdminAppearance/, [panel("admin-ui", "appearance")]],
  [/^host\/features\/sites\/CreateSiteOnboarding/, [panel("sites", "new")]],
  [/^host\/features\/sites\/SiteImportTab/, [panel("import-export", "import")]],
  [/^admin\/comments\/.*\/QueueSection/, [panel("comments")]],
  [/^admin\/comments\//, [panel("comments")]],
  [/^admin\/forms\//, [panel("forms")]],
  [/^admin\/pages\//, [panel("pages")]],
  [/^admin\/posts\//, [panel("posts"), panel("pages")]],
  [/^admin\/redirects\//, [panel("redirects")]],
  [/^admin\/roles\/RolesSection/, [panel("roles", "roles")]],
  [/^admin\/roles\//, [panel("roles", "policies")]],
  [/^admin\/screens\/assistant-settings\/AdminAssistantSwitch/, [panel("ai-assistant", "admin")]],
  [/^admin\/screens\/assistant-settings\//, [panel("ai-assistant", "visitor")]],
  [/^admin\/screens\/collections\//, [panel("collections")]],
  [/^admin\/screens\/database\//, [panel("database", "timeline")]],
  [/^admin\/screens\/email\/EmailActivityTab/, [panel("email", "activity")]],
  [/^admin\/screens\/email\/EmailOverviewTab/, [panel("email", "overview")]],
  [/^admin\/screens\/email\/EmailSenderTab/, [panel("email", "sender")]],
  [/^(?:admin\/screens\/email|user-management\/react\/mail)\/EmailTemplate/, [panel("email", "templates")]],
  [/^user-management\/react\/mail\/EmailProviderTab/, [panel("email", "provider")]],
  [/^admin\/screens\/import-export\//, [panel("import-export", "export")]],
  [/^(?:admin\/screens|cms\/react)\/media\//, [panel("media")]],
  [/^admin\/screens\/menus\//, [panel("menus")]],
  [/^admin\/screens\/plugins\/AddAgentPluginPanel/, [panel("agent-plugins", "add")]],
  [/^admin\/screens\/plugins\/AddPluginPanel/, [panel("plugins", "add")]],
  [/^admin\/screens\/plugins\//, [panel("plugins", "downloaded")]],
  [/^admin\/screens\/settings\/ExternalMcpToolPicker/, [panel("providers", "external-mcp")]],
  [/^admin\/screens\/skills\//, [panel("skills")]],
  [/^admin\/screens\/taxonomy\//, [panel("taxonomy")]],
  [/^admin\/screens\/workspace\//, [panel("workspace"), panel("settings", "workspace")]],
  [/^admin\/security\/host\/AccessToken/, [panel("access-tokens")]],
  [/^admin\/seo\/.*\/SitemapModal/, [panel("seo", "sitemap")]],
  [/^admin\/seo\/.*\/SeoDefaultsSections/, [panel("seo", "defaults")]],
  [/^admin\/seo\//, [panel("seo", "entries")]],
  [/^admin\/widgets\/.*\/RegionPlacementRow/, [panel("widget-regions")]],
  [/^(?:admin\/widgets|cms\/react\/widgets)\//, [panel("widgets")]],
  [/^cms\/react\/collections\//, [panel("collections")]],
  [/^cms\/react\/posts\//, [panel("posts"), panel("pages")]],
  [/^cms\/react\/publish-content\//, [panel("dashboard")]],
  [/^db\/react\/recovery\//, [panel("recovery")]],
  [/^devops\/source-control\//, [panel("source-control")]],
  [/^devops\/deploy\//, [panel("deployment")]],
  [/^integrations\/react\/webhooks\//, [panel("integrations")]],
  [/^ui\/features\/appearance\//, [panel("admin-ui", "appearance")]],
  [/^ui\/features\/connectors\//, [panel("providers", "external-mcp")]],
  [/^ui\/features\/execution\//, [panel("ai-assistant", "admin"), panel("settings", "execution")]],
  [/^ui\/features\/instructions\//, [panel("settings", "instructions")]],
  [/^ui\/features\/media-providers\//, [panel("library", "providers")]],
  [/^ui\/features\/privacy\//, [panel("settings", "privacy")]],
  [/^ui\/features\/skills\//, [panel("skills")]],
  [/^ui\/features\/source-config-list\//, [panel("providers", "external-mcp")]],
  [/^user-management\/react\/users\//, [panel("users")]],
];

const reusableControls: readonly [RegExp, string][] = [
  [/^admin\/screens\/app-identity\//, "The package exposes an identity screen that Tovu does not mount."],
  [/^admin\/react\/entities\/EntityField/, "The entity schema supplies the label and handle when an editor renders each field."],
  [/^chat\/react\/components\/Composer/, "The composer belongs to the chat dock rather than a panel."],
  [/^ui\/react\/components\/CustomSelect/, "The containing field supplies the label; this widget implements its select."],
  [/^ui\/features\/admin-widgets\//, "The containing field supplies the label and handle to these shared inputs."],
  [/^ui\/features\/interactive-ui\//, "These inputs render in tool cards outside the admin panels."],
  [/^ui-kit\/react\/native\//, "These inputs render in tool cards outside the admin panels."],
];

/** A field in a new component needs a placement, even when its label is computed at runtime. */
export function locateAdminFieldComponent({ file }: { file: string }, _optional = {}): readonly Destination[] {
  const mounted = placements.find(([pattern]) => pattern.test(file));
  if (mounted) return mounted[1];
  if (reusableControls.some(([pattern]) => pattern.test(file))) return [];
  throw new Error(`Add the admin panel or tab that mounts declared fields in ${file}.`);
}
