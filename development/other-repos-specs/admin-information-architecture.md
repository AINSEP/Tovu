# Admin information architecture

This comparison uses public source at pinned revisions and the existing WordPress and Directus research. It records route and menu structure. Visible entries depend on the current user, installed extensions, and enabled features. Navigation depth below means choices from the main sidebar to a working screen. An editor, tab, or modal can have its own URL without adding a level to the sidebar.

## Reference systems

### Directus

| Module | Screens and depth |
| --- | --- |
| Content | Module → collection or collection group → item. Singletons go straight to a form. Preview is an item subview. |
| Files | Module → library or folder → file detail. |
| User Directory | Module → user list or role-filtered view → user detail. |
| Insights and Flows | Insights → dashboard and its panels. Flows → folder, list, or flow detail with its operation editor. |
| Settings | Project and appearance, data model, roles and access policies, presets, extensions and marketplace, translations, and AI settings. Schema editing can go from data model → collection → field. |
| Activity and deployment | Operational views are distinct modules in the inspected tree. Module registration checks the user and permissions before adding routes. |

Application extensions can add a module with its own routes or supply a layout, interface, display, or dashboard panel inside an existing module. Content editors manage records in Content and model builders manage collections and fields in Settings.

[Module registration](https://github.com/directus/directus/blob/7ef25318fc81c6d713b03e8ba2cc78ee1989facf/app/src/modules/index.ts) · [Content routes](https://github.com/directus/directus/blob/7ef25318fc81c6d713b03e8ba2cc78ee1989facf/app/src/modules/content/index.ts) · [Settings routes](https://github.com/directus/directus/blob/7ef25318fc81c6d713b03e8ba2cc78ee1989facf/app/src/modules/settings/index.ts) · [Extension and shell notes](directus_specs/app/admin-app.md)

### Ghost

| Sidebar area | Screens and depth |
| --- | --- |
| Content | Posts and Pages → list or saved view → editor. Tags → list → detail. Members → list, saved view or activity → member detail. Comments and Automations appear when available. |
| Publication and audience | Analytics and the site view have direct entries. Network is conditional. Publication staff and member records have separate locations. |
| Settings | Settings opens a secondary navigation for General, Site, Membership, Payments, Email, Search & Social, and Advanced. Groups contain sections such as Staff, Theme, Navigation, signup, tiers, newsletters, integrations, migration, and history. Some actions open a deeper, directly addressable modal. |
| Apps | Installed apps can appear under Apps and can be pinned. The settings router also hosts integration configuration inside its own group. |

The main sidebar prioritizes publishing and audience work. Operational functions such as migration, integrations, and history live in Advanced settings. The settings shell keeps a return path to the screen that opened it.

[Content sidebar](https://github.com/TryGhost/Ghost/blob/f1841e77089e535ff382012f4a963c83ceb8f72a/clients/admin/src/layout/app-sidebar/nav-content.tsx) · [Publication sidebar](https://github.com/TryGhost/Ghost/blob/f1841e77089e535ff382012f4a963c83ceb8f72a/clients/admin/src/layout/app-sidebar/nav-main.tsx) · [Settings groups](https://github.com/TryGhost/Ghost/blob/f1841e77089e535ff382012f4a963c83ceb8f72a/clients/admin/src/settings/layout/settings-groups.ts) · [Settings routes](https://github.com/TryGhost/Ghost/blob/f1841e77089e535ff382012f4a963c83ceb8f72a/clients/admin/src/settings/routes.tsx) · [App sidebar](https://github.com/TryGhost/Ghost/blob/f1841e77089e535ff382012f4a963c83ceb8f72a/clients/admin/src/layout/app-sidebar/nav-apps.tsx)

### Payload

| Sidebar area | Screens and depth |
| --- | --- |
| Dashboard and personal account | Dashboard is the start screen. Account is a separate route. |
| Collections | Configured group → collection list → document editor. Creation, preview, version history and trash are child views where enabled. Navigation includes only visible collections. |
| Globals | Configured group → global editor. Global records are singletons and can also have versions. Site settings often belong here when the application declares them as globals. |
| System and custom screens | User, media, and operational collections appear where the project groups them. Custom admin views and navigation components offer separate routes or link placements. |

The deployment defines the content taxonomy. Admin components can add links before or after the generated links, supply a Settings menu, or register custom views. This allows one content model to drive both editors and navigation.

[Navigation assembly](https://github.com/payloadcms/payload/blob/c3bb921197a77055b2870b1f63206c935adb3893/packages/ui/src/elements/Nav/index.tsx) · [Admin route resolution](https://github.com/payloadcms/payload/blob/c3bb921197a77055b2870b1f63206c935adb3893/packages/ui/src/views/Root/getRouteData.ts)

### Strapi

| Sidebar area | Screens and depth |
| --- | --- |
| Home and Content Manager | Home is the dashboard. Content Manager → collection type → list → document, or single type → singleton document. Edit configuration and document actions stay inside that module. |
| Content-Type Builder and Media Library | Schema and component design belong to Content-Type Builder. Media Library is a separate asset module with browsing, upload, and detail actions. |
| Settings | A separate settings sidebar leads to administrators, roles, API and transfer tokens, webhooks, and plugin information, with list and create or edit routes where applicable. Edition and installed plugins affect the inventory. |
| Plugins | Plugins can register main-menu entries, contribute settings links, or inject UI components into designated extension zones. |

The top-level split distinguishes content editing, schema editing, and operations. Within each module, a local sidebar lists types or settings categories without duplicating those entries in the main rail.

[Content Manager registration](https://github.com/strapi/strapi/blob/7e5b6ac8b3c1f835d63aec1e935b19ab56f21590/packages/core/content-manager/admin/src/index.ts) · [Content-Type Builder registration](https://github.com/strapi/strapi/blob/7e5b6ac8b3c1f835d63aec1e935b19ab56f21590/packages/core/content-type-builder/admin/src/index.ts) · [Settings routes](https://github.com/strapi/strapi/blob/7e5b6ac8b3c1f835d63aec1e935b19ab56f21590/packages/core/admin/admin/src/pages/Settings/constants.ts) · [Extension APIs](https://github.com/strapi/strapi/blob/7e5b6ac8b3c1f835d63aec1e935b19ab56f21590/packages/core/admin/admin/src/StrapiApp.tsx)

### WordPress

| Sidebar area | Screens and depth |
| --- | --- |
| Dashboard | Home and Updates. Dashboard widgets can provide additional entry points. |
| Posts, Media, Pages, Comments | Posts and Pages expose list and create screens and open editors from the list. Posts expose Categories and Tags. Media has Library and Add Media. Comments opens moderation. |
| Appearance and Plugins | Appearance leads to themes and theme-dependent editing screens. Plugins leads to installed plugins and install and edit tools where permitted. |
| Users, Tools, Settings | Users has list, create, and profile. Tools includes import, export, site health, and personal data workflows. Settings groups general, writing, reading, discussion, media, permalink, and privacy screens. |
| Network Admin | Multisite has a distinct admin scope with its own site, user, theme, plugin, update, and settings management. |

The standard sidebar is two levels. Detail and editor pages usually sit below the active menu item without another sidebar level. Plugins can register top-level and submenu pages gated by capabilities, add editor meta boxes, and contribute dashboard widgets.

[Core menu](https://github.com/WordPress/WordPress/blob/b7e337ca54a67efe05fe4e10e583633911c83090/wp-admin/menu.php) · [Menu registration](wordpress_specs/wp-admin/admin-bootstrap.md) · [Dashboard widgets](wordpress_specs/wp-admin/dashboard.md) · [Network scope](wordpress_specs/wp-admin/network-admin.md)

## Host navigation specification

This draft describes the current groups and the descriptor rules for additions. The existing panel registry remains the source of route ownership, navigation placement, and section rendering. A new taxonomy, relabeled groups, and runtime plugin entries in the main sidebar would require separate decisions.

| Group | Core panels and relationships |
| --- | --- |
| Overview | Dashboard and site-level entry points. Standalone entry points and compatibility redirects retain their declared navigation behavior. |
| Content | Pages, posts, media, library, collections, menus, widgets, taxonomy, forms. Lists own their create and edit routes. Collection definitions and entries have distinct views within the collection area. |
| People | Users, authentication, roles, members, comments. Staff administration and visitor records have separate entry points. |
| Studio | Themes, admin appearance, and playground. Theme inspection and preview remain child workflows. |
| Add-Ons | Plugins, agent plugins, skills, and Integrations (`providers`). Plugin detail owns contributed settings and admin surfaces. |
| Commerce | Orders, products, subscriptions, and billing. Use module availability for the owning panel. |
| Operations | Database, recovery, storage, deployment, source control, Secrets (`access-tokens`), observability, and activity log. |
| Administration | Settings, cookie consent, email, and trash. The workspace route redirects to the Workspace tab in Settings. The notifications route redirects to Email. |
| Marketing | SEO, redirects, newsletter, and analytics. |

[Panel registry](../../apps/admin/src/panels.tsx) · [Navigation projection](../../apps/admin/src/nav.ts)

| Descriptor | Owner | Required information |
| --- | --- | --- |
| Core panel | Host or an installed host module | Stable panel ID, render binding, owned route patterns, and optional navigation label, group and icon. Record visibility permissions and module or release conditions where applicable. |
| Registry-contributed view | The core panel that owns the resource registry | Resource kind and stable resource ID, parent panel, intended view, and any availability or permission constraints. Resolve the resource from current registry state. Use the parent panel for sidebar selection. Collection entries and widget editors follow this model. |
| Plugin-shipped surface | Installed plugin with a host-admitted contribution | Plugin ID, surface ID, local title, lifecycle and access conditions, and declared actions. Open the surface from its owning plugin detail, using the existing host frame and action ports. |

Deep links must reopen the same working view and keep its owning panel selected when that panel has a sidebar entry. An omitted navigation item still permits a declared route. Navigation visibility, direct route access, assistant reachability, and server authorization each follow their own contracts. A newly contributed route needs a stable owner and a permission check at the server boundary. If the contribution disappears, the host should render its existing unavailable or missing state.

[Panel integration bindings](../../apps/admin/src/integrations/jini-admin/panel-mounts.ts) · [Plugin surface ports](../../apps/admin/src/features/plugins/hooks/agent-plugin-surfaces-dependencies.hooks.ts)
