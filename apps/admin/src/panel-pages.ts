import { lazy } from "react";

/**
 * Tovu's route components. React loads each lazy feature's public entry only when that page
 * renders. Related detail routes may share their feature chunk and keep the keys/props declared in
 * panels.tsx. Comments, Redirects, SEO, and Widgets adapters stay eager because Jini already
 * defers their actual pages/tabs; another import here adds a serial wrapper-loading step.
 * Navigation redirects and the Forms bridge also stay eager: Jini keeps Forms List eager to let
 * its API read escape saturated streams; adding a native import before that read would restore
 * the documented loading deadlock.
 * Jini already loads the Form Editor itself lazily beneath this bridge.
 * A screen's live hooks are bound in the file loaded here, never in panels.tsx: panels.tsx loads with
 * the admin, so a hook imported there is downloaded before the first page shows.
 * React owns promise caching and forwards failed imports to the existing root error handling.
 * Use these components only beneath the panel registry's Suspense boundary.
 */
export const Skills = lazy(() => import("./features/skills/SkillsPage").then(module => ({ default: module.Skills })));
export const Themes = lazy(() => import("./features/themes").then(module => ({ default: module.Themes })));
export const ThemeExplore = lazy(() => import("./features/themes").then(module => ({ default: module.ThemeExplore })));
export const AdminUi = lazy(() => import("./features/admin-ui/AdminUi").then(module => ({ default: module.AdminUi })));
export const Dashboard = lazy(() => import("./features/dashboard").then(module => ({ default: module.Dashboard })));
export const ImportExport = lazy(() => import("./features/import-export/ImportExport").then(module => ({ default: module.ImportExport })));
export const CookieConsent = lazy(() => import("./integrations/jini-admin/consent-screen").then(module => ({ default: module.CookieConsent })));
// Separate entries keep the list from loading the editor and its TipTap dependencies.
export const PostEditor = lazy(() => import("./features/posts/PostEditor").then(module => ({ default: module.PostEditor })));
export const Posts = lazy(() => import("./features/posts/Posts").then(module => ({ default: module.Posts })));
export const PageEditor = lazy(() => import("./features/pages/PageEditor").then(module => ({ default: module.PageEditor })));
export const Pages = lazy(() => import("./features/pages").then(module => ({ default: module.Pages })));
export { Comments } from "@jini-ai/admin/screens/comments";
export const Analytics = lazy(() => import("./integrations/jini-admin/analytics-page").then(module => ({ default: module.Analytics })));
export const Library = lazy(() => import("./features/library/Library").then(module => ({ default: module.Library })));
export const Menus = lazy(() => import("./features/menus").then(module => ({ default: module.Menus })));
export const MenuEditor = lazy(() => import("./features/menus").then(module => ({ default: module.MenuEditor })));
// App needs the redirect on every route. Keep its sibling detail screen out of that eager path.
export const IntegrationDeliveries = lazy(() => import("./features/integrations/integration-deliveries-panel")
  .then(module => ({ default: module.IntegrationDeliveries })));
export const Providers = lazy(() => import("./features/providers/Providers").then(module => ({ default: module.Providers })));
export const Users = lazy(() => import("./features/users").then(module => ({ default: module.Users })));
export const Authentication = lazy(() => import("./features/authentication").then(module => ({ default: module.Authentication })));
export const Roles = lazy(() => import("./features/roles").then(module => ({ default: module.Roles })));
export const SettingsUi = lazy(() => import("./features/settings/SettingsUi").then(module => ({ default: module.SettingsUi })));
export { Seo } from "@jini-ai/admin/screens/seo";
// The SEO screen mounts through the host module scope; panels.tsx injects these into it.
export { useModulePanel, bindModuleLoading } from "./integrations/jini-admin/modules.hooks";
export { SeoModuleLoading } from "./integrations/jini-admin/seo-module.hooks";
export { Redirects } from "@jini-ai/admin/screens/redirects";
export { RedirectsModuleLoading } from "./integrations/jini-admin/redirects-module.hooks";
export const Plugins = lazy(() => import("./features/plugins/Plugins").then(module => ({ default: module.Plugins })));
export const AgentPlugins = lazy(() => import("./features/plugins/AgentPlugins").then(module => ({ default: module.AgentPlugins })));
// The Forms screens rely on these host stylesheets; they load with the eager Forms bridge.
import "./styles/native-domain-dialogs.css";
import "./styles/form-field-attrs.css";
import "./styles/form-field-settings.css";
export { FormsList, FormEditor } from "@jini-ai/admin/screens/forms";
export const Collections = lazy(() => import("./features/collections").then(module => ({ default: module.Collections })));
export const CollectionEntries = lazy(() => import("./features/collections").then(module => ({ default: module.CollectionEntries })));
export const CollectionEntryEditor = lazy(() => import("./features/collections/collection-entry-panel").then(module => ({ default: module.CollectionEntryEditor })));
export const Taxonomy = lazy(() => import("./features/taxonomy/TaxonomyScreen").then(module => ({ default: module.Taxonomy })));
export const Trash = lazy(() => import("./features/trash/Trash").then(module => ({ default: module.Trash })));
export const Email = lazy(() => import("./features/email/email-panel").then(module => ({ default: module.EmailPanel })));
export const EmailTemplateEditor = lazy(() => import("./features/email/email-panel").then(module => ({ default: module.EmailTemplateEditorPanel })));
export const Database = lazy(() => import("./features/database/database-panel").then(module => ({ default: module.DatabasePanel })));
export const Recovery = lazy(() => import("./features/recovery/recovery-panel").then(module => ({ default: module.Recovery })));
export const Storage = lazy(() => import("./features/storage/Storage").then(module => ({ default: module.Storage })));
export const Deployment = lazy(() => import("./features/deployment/deployment-panel").then(module => ({ default: module.Deployment })));
export const SourceControl = lazy(() => import("./features/source-control/source-control-panel").then(module => ({ default: module.SourceControl })));
export const Security = lazy(() => import("./features/security/Security").then(module => ({ default: module.Security })));
export const Observability = lazy(() => import("./features/observability").then(module => ({ default: module.Observability })));
export { WidgetsLibrary, WidgetInstanceEditor, WidgetRegions, WidgetRegionEditor } from "@jini-ai/admin/screens/widgets";
export { WorkspaceRedirect } from "./features/workspace/WorkspaceRedirect";
export const AiAssistant = lazy(() => import("./features/ai-assistant/ai-assistant-panel").then(module => ({ default: module.AiAssistantPanel })));
export const Playground = lazy(() => import("./features/playground").then(module => ({ default: module.Playground })));
export const Sites = lazy(() => import("./features/sites").then(module => ({ default: module.Sites })));
export const Media = lazy(() => import("./media-panel").then(module => ({ default: module.MediaPanel })));
export const Routines = lazy(() => import("./features/routines").then(module => ({ default: module.Routines })));
