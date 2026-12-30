import { afterEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "./render-with-jini-kits";
import { inspectRowControls, type ListFixture, type EngineListFixture } from "./list-control-names";
import { installedListFixtures } from "./row-control-installed-fixtures";
import { operationsListFixtures } from "./row-control-operations-fixtures";
import { detailListFixtures } from "./row-control-detail-fixtures";
import { Themes } from "@/features/themes/Themes";
import type { ThemesController } from "@/features/themes/hooks/use-themes.hooks";
import { ThemePagesTab } from "@/features/pages/ThemePagesTab";
import { HeldBackThemes } from "@/features/themes/HeldBackThemes";
import { createFakeHeldBackThemesPort } from "@/features/themes/hooks/held-back-themes-dependencies.hooks";
import { useHeldBackThemes } from "@/features/themes/hooks/use-held-back-themes.hooks";
import { Recovery } from "@/features/recovery/recovery-panel";
import type { AdminRestorePoint } from "@jini-ai/admin/core";
import { SiteExportTab } from "@/features/sites/SiteExportTab";
import { SiteImportTab } from "@/features/sites/SiteImportTab";
import { AllSitesTab, SiteTrashTab } from "@/features/sites/sites-list-tabs";
import { staticListPrefs } from "@/features/sites/__tests__/site-list-prefs.fixture";
import { createFakeSiteTransferPort, type SiteImport, type SiteShare } from "@/features/sites/hooks/site-transfer-dependencies.hooks";
import { useSiteExport, useSiteImport } from "@/features/sites/hooks/use-site-transfer.hooks";
import type { AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { EmailAutomationsTab } from "@jini-ai/admin/screens/email/EmailAutomationsTab";
import type { EmailAutomationSummary } from "@jini-ai/core/contracts/mail";
import { ApiError } from "@/lib/admin-http/request";
import { Media } from "@jini-ai/admin/screens/media/Media";
import type { PreviewStage } from "@jini-ai/admin/screens/media/hooks/use-media-preview.hooks";
import { MEDIA_PROPS } from "@/media-panel";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { fakeGridPage } from "@/features/media/hooks/media-dependencies.hooks";
import { mediaApi } from "@/features/media/api/media-api";
import { SitesHomeSetting } from "@/features/sites/SitesHomeSetting";
import { Pages } from "@/features/pages/Pages";
import { Posts } from "@/features/posts/Posts";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { buildPageRowMenuHandleMap } from "@jini-ai/admin/pages/pages-list-rules";
import { buildPostRowMenuHandleMap } from "@jini-ai/cms/react/posts/posts-list-rules";
import { Trash } from "@/features/trash/Trash";
import { useTrash } from "@jini-ai/admin/screens/trash/hooks/use-trash.hooks";
import { createFakeTrashPort } from "@/features/trash/hooks/trash-dependencies.hooks";
import { trashHostDeps } from "@/features/trash/hooks/use-trash.hooks";
import { AdminThemes } from "@/features/admin-themes/AdminThemes";
import { ADMIN_THEMES } from "@/admin-themes/registry";
import { DEFAULT_APPEARANCE, DEFAULT_INTERFACE } from "@/lib/admin-settings-defaults";
import { Menus } from "@/features/menus/menus-panel";
import { Collections } from "@/features/collections";
import { Members } from "@jini-ai/user-management/react";
import { createFakeMembersPort, createFakeRolesPort, createFakeUsersPort } from "@jini-ai/user-management/react/testing";
import { membersScreenProps } from "@/features/members/members-screen-props";
import { useMembers } from "@/features/members/hooks/members-controller.hooks";
import { Library } from "@/features/library/Library";
import { createFakeLibraryPort, fakeDocument } from "@/features/library/__tests__/library-port.fixture";
import { defaultLibraryPort } from "@/features/library/hooks/library-dependencies.hooks";
import { Users } from "@/features/users";
import { useUsers } from "@/features/users/hooks/use-wired-users.hooks";
import { Roles } from "@/features/roles";
import { useRoles } from "@jini-ai/admin/roles/hooks/use-roles.hooks";
import { ROLES_API_ERRORS } from "@/features/roles/roles-host-binding";
import { Deployment } from "@/features/deployment/deployment-panel";
import { deploymentApi } from "@/features/deployment/deployment-host-ports";
import { RowControlModule } from "./row-control-module-fixtures";
import { Taxonomy } from "@/features/taxonomy/TaxonomyScreen";
import type { TaxonomyController } from "@jini-ai/admin/screens/taxonomy/hooks/use-taxonomy.hooks";
import { EmailTemplatesTab } from "@jini-ai/admin/screens/email/EmailTemplatesTab";
import { AccessTokensTab } from "@/features/security/AccessTokensTab";
import { bindAccessTokens } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import { ACCESS_TOKENS_BINDINGS } from "@/integrations/jini-admin/security-controller-bindings";
import { createFakeAccessTokensPort } from "@/features/security/hooks/access-tokens-dependencies.hooks";
import { OTHER_CREDENTIAL_STORES } from "@/features/security/other-credential-stores";
import { otherCredentialStoreInfo } from "@jini-ai/integrations/react/credentials/other-credential-stores";
import { PUBLISH_TARGETS } from "@/features/deployment/__tests__/publish-targets.fixture";

const t = (key: string) => key;
const stamp = "2026-02-03T10:00:00.000Z";
const ids = ["north", "south"];

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function table({ name, view, tableName }: Pick<ListFixture, "name" | "view"> & { tableName?: string }, _optional = {}): ListFixture {
  return { name, view, rowSelector: "tbody tr", ready: () => screen.findByRole("table", tableName ? { name: tableName } : {}) };
}

const themeController: ThemesController = {
  settings: { workspaceId: "fixture", activeThemeId: "north", updatedAt: stamp },
  themes: ids, themeNames: { north: "Studio", south: "Studio" }, busyTheme: null, error: null,
  activate: vi.fn(async () => {}), duplicate: vi.fn(async () => {}), t,
};

const heldBackPort = createFakeHeldBackThemesPort({ themes: ids.map(id => ({
  id, name: "Studio", tier: "static", files: 1, bytes: 10, original: false,
})) });

function HeldBackFixture() {
  const controller = useHeldBackThemes({ port: heldBackPort, t, onRestored: () => {} });
  return <HeldBackThemes controller={controller} t={t} />;
}

const points: AdminRestorePoint[] = ids.map(id => ({ id, trigger: "manual", costClass: "cheap", kind: "full", watermarkAtCapture: 1, createdAt: stamp }));
const shares: SiteShare[] = ids.map(shareId => ({
  shareId, file: "site.tovu.zip", bytes: 1, url: `https://static.example.test/${shareId}`, status: "active", createdAt: stamp,
}));
const imports: SiteImport[] = ids.map(importId => ({
  importId, newSiteName: "Studio", source: { url: "https://static.example.test/import" }, state: "needs-owner", createdAt: stamp,
}));
const transfer = createFakeSiteTransferPort({ listImports: async () => ({ imports }), listShares: async () => ({ shares }) });

const sites = ids.map(name => ({ name, dir: `/${name}`, displayName: "Studio", active: false, createdAt: stamp }));
const snapshot: AdminSitesSnapshot = {
  sites, switchingEnabled: true, persistedSiteName: null,
  currentSite: { name: "current", dir: "/current", dirOverridden: false, listed: true },
};

const automations: EmailAutomationSummary[] = ids.map(sourceId => ({
  senderId: "forms", sourceId, label: "Contact form", eventName: "submitted", configured: true, enabled: true,
  readiness: { ready: true, blockers: [] },
}));
const templates = ids.map(id => ({ id, name: "Welcome", subject: "Welcome to the site", fields: [], version: 1, updatedAt: stamp }));

const useFixtureAccessTokens = bindAccessTokens({ ...ACCESS_TOKENS_BINDINGS,
  hooks: { ...ACCESS_TOKENS_BINDINGS.hooks, useLocaleHook: () => "en" },
  port: createFakeAccessTokensPort({
    publishTargets: { list: async () => PUBLISH_TARGETS },
    publish: { list: async () => ({ executionMode: "self-hosted-cli", credentials: ids.map((id, index) => ({
      id, providerId: index === 0 ? "netlify" : "vercel", credentialType: "vendor", worksFor: [], label: "Studio",
      configured: true, isDefault: true, createdAt: stamp, updatedAt: stamp, accountLabel: null,
    })) }) },
  }),
});

function AccessTokenFixture() {
  return <AccessTokensTab useAccessTokensHook={useFixtureAccessTokens} useOtherCredentialsHook={() => ({
    groups: [], loadError: null, totalCount: 0, matchCount: 0, setDraftToken: vi.fn(), replace: vi.fn(async () => {}),
    remove: vi.fn(async () => {}), t,
  })} />;
}

function OtherCredentialsFixture() {
  const store = otherCredentialStoreInfo({ stores: OTHER_CREDENTIAL_STORES, id: "external-mcp" });
  const rows = ids.map(itemId => ({
    key: `${store.id}:${itemId}`, store, itemId, name: "Editor", valueFact: "Configured", updatedAt: null, token: "", saving: false, error: null,
  }));
  return <AccessTokensTab useAccessTokensHook={useFixtureAccessTokens} useOtherCredentialsHook={() => ({
    groups: [{ store, rows }], loadError: null, totalCount: rows.length, matchCount: rows.length,
    setDraftToken: vi.fn(), replace: vi.fn(async () => {}), remove: vi.fn(async () => {}), t,
  })} />;
}

const media: AdminMedia[] = ids.map(id => ({
  id, workspaceId: "fixture", slug: id, title: "Gallery image", alt: "", caption: "", credit: "", sha256: id,
  status: "active", contentType: "image/png", createdAt: stamp, updatedAt: stamp, version: 1,
  width: null, height: null, cssClass: null, htmlAttributes: null, publicUrl: `/media/${id}`,
}));

function mediaView({ stage }: { stage: PreviewStage }, _optional = {}) {
  vi.spyOn(mediaApi, "listMediaGrid").mockImplementation(async view => fakeGridPage({ ...view, items: media }));
  return <Media {...MEDIA_PROPS} hooks={{ ...MEDIA_PROPS.hooks,
    useMediaProviderCatalogHook: () => null,
    useMediaPreviewHook: asset => ({ stage, src: `/media/${asset.id}/original`, altText: "", shape: null,
      handleImageError: vi.fn(), handleVideoError: vi.fn(), handleImageLoad: vi.fn(), handleVideoMetadata: vi.fn() }),
  }} />;
}

function FoldersFixture() {
  return <SitesHomeSetting useSettings={() => ({
    open: true, show: vi.fn(), close: vi.fn(), home: "/sites", setHome: vi.fn(), roots: "", setRoots: vi.fn(),
    config: { sitesHome: "/sites", siteRoots: [], databases: "inSite", configPath: "/sites/config.json", appData: "/app",
      overrides: { sitesHome: false, siteRoots: false }, warning: null },
    rootList: ["/archive/north", "/archive/south"], addedIndex: null, setRootAt: vi.fn(), addRoot: vi.fn(), removeRoot: vi.fn(),
    databases: "inSite", setDatabases: vi.fn(), save: vi.fn(async () => {}), saving: false, error: null,
    useAppData: vi.fn(async () => {}), useLocalHome: vi.fn(async () => {}),
  })} />;
}

function contentRows({ kind }: { kind: "page" | "post" }, _optional = {}): AdminPost[] {
  return ids.map(id => ({ id, workspaceId: "fixture", title: "Welcome", slug: id, kind, status: "published", updatedAt: stamp, bodyJson: {}, version: 1 }));
}

const pages = contentRows({ kind: "page" });
const posts = contentRows({ kind: "post" });
const listState = { error: null, creating: false, rowSavingId: null, pendingDelete: null, setPendingDelete: vi.fn() };
const trashPort = createFakeTrashPort({ items: ids.map(id => ({
  id, entityId: id, entityType: "post", title: "Welcome", subtitle: `/${id}`, trashedAt: stamp, purgeAfter: stamp, daysRemaining: 1,
  actorPrincipalId: "fixture-actor", actorPluginId: null, actorUsername: null,
})) });
const members = createFakeMembersPort({}, { members: ids.map(id => ({
  id, workspaceId: "fixture", email: `${id}@example.test`, name: "Studio", status: "active", createdAt: stamp, updatedAt: stamp, version: 1,
})) });
const users = createFakeUsersPort({}, { users: ids.map(principalId => ({
  principalId, workspaceId: "fixture", username: `editor-${principalId}`, email: `${principalId}@example.test`,
  status: "active", createdAt: stamp, roleIds: [], policyIds: [],
})) });
const roles = createFakeRolesPort({}, {
  roles: ids.map(id => ({ id, workspaceId: "fixture", name: `Editor ${id}`, isBuiltin: false, version: 1 })),
  policies: ids.map(id => ({ id, workspaceId: "fixture", name: `Editing ${id}`, isBuiltin: false, isFrozen: false, version: 1 })),
});

function libraryView() {
  const port = createFakeLibraryPort({ documents: ids.map(id => fakeDocument({ filename: "notes.md" }, { overrides: { id, slug: id } })) });
  vi.spyOn(defaultLibraryPort, "listDocuments").mockImplementation(port.listDocuments);
  vi.spyOn(defaultLibraryPort, "me").mockImplementation(port.me);
  vi.spyOn(defaultLibraryPort, "listUsers").mockResolvedValue({ users: [] });
  return <Library tabId="documents" />;
}

function historyView() {
  vi.spyOn(deploymentApi, "listDeployHistory").mockResolvedValue({ deploys: ids.map(deploymentId => ({
    kind: "deploy", target: "fixture-host", projectName: "Studio", url: "https://static.example.test/", status: "accepted",
    publishedAt: stamp, triggeredBy: "admin_ui", deploymentId,
  })) });
  return <Deployment tabId="history" useAdminLocaleHook={() => "en"} />;
}

function taxonomyController(): TaxonomyController {
  return {
    taxonomies: ids.map(id => ({ taxonomy: { id, name: `Category ${id}`, hierarchical: false, status: "active", updatedAt: stamp, version: 1 },
      terms: [{ id: `${id}-term`, taxonomyId: id, name: "Tutorial", parentId: null, status: "active", updatedAt: stamp, version: 1 }] })),
    copyHtmlEmbed: vi.fn(), copyFeedback: null, error: null, selectedTermId: null, setSelectedTermId: vi.fn(), selected: null,
    load: vi.fn(), formOpen: false, setFormOpen: vi.fn(), pendingDeleteTerm: null, requestDeleteTerm: vi.fn(), deleteTermBusy: false,
    deleteTermBlocked: null, confirmDeleteTerm: vi.fn(), pendingDeleteTaxonomy: null, requestDeleteTaxonomy: vi.fn(),
    deleteTaxonomyBusy: false, deleteTaxonomyBlocked: null, confirmDeleteTaxonomy: vi.fn(), t,
  };
}

function AdminThemesFixture() {
  const [classic] = ADMIN_THEMES;
  if (!classic) throw new Error("Admin Themes needs the installed default manifest");
  const themes = [classic, ...ids.map(id => ({ ...classic, id, name: "Studio" }))];
  return <AdminThemes themes={themes} env={{ root: document.createElement("html") }} port={{
    loadInterface: async () => DEFAULT_INTERFACE, loadAppearance: async () => DEFAULT_APPEARANCE,
    saveInterface: vi.fn(async () => []), saveAppearance: vi.fn(async () => []),
  }} />;
}

const hostLists: ListFixture[] = [
  { name: "Themes cards", view: () => <Themes useThemesHook={() => themeController} />, rowSelector: ".theme-grid .theme-card",
    ready: () => screen.findByRole("group", { name: "Themes" }) },
  { name: "Themes with an already numbered name", rowCount: 3, rowSelector: ".theme-grid .theme-card",
    view: () => <Themes useThemesHook={() => ({ ...themeController, themes: [...ids, "central"],
      themeNames: { ...themeController.themeNames, central: "Studio (1)" } })} />,
    ready: () => screen.findByRole("group", { name: "Themes" }) },
  table({ name: "Theme Pages", view: () => <ThemePagesTab activeThemeId="north" error={null} savingPageId={null} setPagePublished={vi.fn()} t={t}
    pages={ids.map(pageId => ({ pageId, filePath: `pages/${pageId}.html`, published: true, resettable: true, collidingContent: null }))} /> }),
  { name: "Held-back themes", view: () => <HeldBackFixture />, rowSelector: ".held-back-list > li",
    ready: () => screen.findByRole("region", { name: "Held back on import" }) },
  table({ name: "Restore points", view: () => <Recovery useRecoveryHook={() => ({
    points, locale: "en", t, status: { costClass: "cheap", banner: null }, error: null, creating: false,
    createRestorePoint: vi.fn(async () => {}), selected: null, setSelected: vi.fn(),
  })} /> }),
  table({ name: "Site export history", tableName: "Exports",
    view: () => <SiteExportTab t={t} useExport={() => useSiteExport({ t, port: transfer })} /> }),
  table({ name: "Site import history", tableName: "Past imports",
    view: () => <SiteImportTab t={t} useImport={() => useSiteImport({ t, port: transfer })} /> }),
  { name: "All sites", rowSelector: ".jini-sites-grid article", ready: () => screen.findByRole("group", { name: "Sites" }),
    view: () => <AllSitesTab sites={sites} snapshot={snapshot} switchingEnabled activatingName={null} createdName={null}
      onActivate={vi.fn()} listPrefs={staticListPrefs()} t={t} /> },
  { name: "Extra site folders", rowSelector: ".sites-settings-roots > li", ready: () => screen.findByRole("button", { name: "Remove folder 2" }),
    view: () => <FoldersFixture /> },
  { name: "Admin theme cards", rowSelector: ".admin-themes-grid [role=radio][aria-checked=false]", view: () => <AdminThemesFixture />,
    ready: () => waitFor(() => expect(screen.getByRole("radio", { name: /Classic/ })).toBeEnabled()) },
];

const engineLists: EngineListFixture[] = [
  ...installedListFixtures,
  ...operationsListFixtures,
  ...detailListFixtures,
  { name: "Email automations", source: "@jini-ai/admin/dist/screens/email/EmailAutomationsTab.js:14", rowSelector: ".jini-admin-email-list > li",
    view: () => <EmailAutomationsTab locale="en" ApiError={ApiError} load={async () => ({ automations })} open={vi.fn()} />,
    ready: () => screen.findByRole("list") },
  { name: "Site Trash", source: "@jini-ai/admin/dist/screens/sites/SiteTrashTab.js:17", rowSelector: ".jini-sites-trash-card",
    view: () => <SiteTrashTab snapshot={{ ...snapshot, localManagementEnabled: true, trash: ids.map(id => ({ id, name: "studio", displayName: "Studio" })) }}
      controller={{ checked: { north: true, south: true }, error: null, busyName: null, toggleChecked: vi.fn(), run: vi.fn(async () => {}) }} t={t} />,
    ready: () => screen.findByRole("group", { name: "Site Trash" }) },
  ...(["image", "unsupported"] as const).map(stage => ({
    name: `Media cards (${stage})`, source: "@jini-ai/admin/dist/screens/media/MediaPreview.js:36,57,74 and MediaCards.js:29,39", rowSelector: ".media-card",
    view: () => mediaView({ stage }),
    ready: () => screen.findAllByRole("button", { name: /^Edit "Gallery image/ }),
  })),
  { source: "@jini-ai/admin/dist/pages/Pages.js:96,132", ...table({ name: "My Pages", view: () => <Pages
    usePagesHook={() => ({ ...listState, pages, t, locale: "en", rowMenuHandleById: buildPageRowMenuHandleMap({ pages }),
      createPage: vi.fn(async () => {}), togglePagePublish: vi.fn(async () => {}), removePage: vi.fn(async () => {}) })}
    useThemePagesHook={() => ({ pages: [], pageCount: 0, activeThemeId: "north", error: null, savingPageId: null, setPagePublished: vi.fn(async () => {}) })} /> }) },
  { source: "@jini-ai/admin/dist/posts/PostsColumns.js:14,38", ...table({ name: "Posts", view: () => <Posts
    usePostsHook={() => ({ ...listState, posts, rowMenuHandleById: buildPostRowMenuHandleMap({ posts }),
      createPost: vi.fn(async () => {}), togglePostPublish: vi.fn(async () => {}), removePost: vi.fn(async () => {}) })} /> }) },
  { source: "@jini-ai/admin/dist/screens/trash/Trash.js:39,40", ...table({ name: "Content Trash",
    view: () => <Trash useTrashHook={() => useTrash({ port: trashPort, locale: "en", ...trashHostDeps })} /> }) },
  { source: "@jini-ai/admin/dist/screens/menus/Menus.js:15,20", ...table({ name: "Menus", view: () => <Menus useMenusHook={() => ({
    menus: ids.map(id => ({ id, workspaceId: "fixture", slug: id, title: "Primary nav", status: "published", items: [], locations: [], updatedAt: stamp, version: 1 })),
    error: null, pendingTrash: null, trashing: false, requestTrash: vi.fn(), confirmTrash: vi.fn(async () => {}), cancelTrash: vi.fn(), t,
  })} /> }) },
  { source: "@jini-ai/admin/dist/screens/collections/CollectionsTable.js:9,49,55,66", ...table({ name: "Collections", view: () => <Collections useCollectionsHook={() => ({
    types: ids.map(key => ({ key, workspaceId: "fixture", label: "Recipe", fields: [], status: "active", version: 1 })),
    error: null, showNewDialog: false, setShowNewDialog: vi.fn(), pendingLifecycle: null, setPendingLifecycle: vi.fn(),
    editingFieldsFor: null, setEditingFieldsFor: vi.fn(), actionError: null, load: vi.fn(), runLifecycle: vi.fn(async () => {}),
    copiedKey: null, copyFallback: null, copyEmbedCode: vi.fn(async () => {}), t: ({ key }) => key, locale: "en",
  })} /> }) },
  { source: "@jini-ai/user-management/dist/react/members/Members.js", ...table({ name: "Members",
    view: () => <Members {...membersScreenProps} useMembersHook={() => useMembers({ port: members })} /> }) },
  { source: "@jini-ai/user-management/dist/react/users/Users.js", ...table({ name: "Users",
    view: () => <Users useUsersHook={() => useUsers({ port: users })} /> }) },
  ...(["roles", "policies"] as const).map(tabId => ({ source: `@jini-ai/admin/dist/roles/${tabId === "roles" ? "RolesSection" : "PolicyRow"}.js`,
    ...table({ name: tabId, view: () => <Roles tabId={tabId}
      useRolesHook={() => useRoles({ port: roles, errors: ROLES_API_ERRORS, useAdminLocale: () => "en" })} /> }),
  })),
  { source: "@jini-ai/admin/dist/screens/library/Library.js:90,103", ...table({ name: "Library documents", view: libraryView }) },
  { source: "@jini-ai/devops/dist/deploy/react/HistoryTab.js:22", name: "Deployment History",
    rowSelector: "ol > li", ready: () => screen.findByRole("list"), view: historyView },
  { source: "@jini-ai/admin/dist/forms/react/hooks/forms-view.hooks.js:18", ...table({ name: "Forms",
    view: () => <RowControlModule moduleId="forms" pageId="list" /> }) },
  { source: "@jini-ai/admin/dist/forms/react/components/FormFieldRow.js:37,44", ...table({ name: "Form fields",
    view: () => <RowControlModule moduleId="forms" pageId="editor" params={{ formId: "north" }} /> }) },
  { source: "@jini-ai/admin/dist/forms/react/components/FormSubmissionsTable.js:15", ...table({ name: "Form submissions",
    view: () => <RowControlModule moduleId="forms" pageId="editor" query="tab=submissions" params={{ formId: "north" }} /> }) },
  { source: "@jini-ai/admin/dist/comments/react/components/QueueActionsCell.js:11", ...table({ name: "Comments queue",
    view: () => <RowControlModule moduleId="comments" pageId="queue" /> }) },
  { source: "@jini-ai/admin/dist/widgets/react/components/WidgetTableColumns.js:12,46", ...table({ name: "Widgets library",
    view: () => <RowControlModule moduleId="widgets" pageId="library" /> }) },
  { source: "@jini-ai/admin/dist/widgets/react/pages/WidgetRegions.js:26", ...table({ name: "Widget regions",
    view: () => <RowControlModule moduleId="widgets" pageId="regions" /> }) },
  { source: "@jini-ai/admin/dist/widgets/react/components/RegionPlacementRow.js:6,9", name: "Widget placements", rowSelector: ".menu-item-row",
    ready: () => screen.findAllByRole("button", { name: /^Remove: / }),
    view: () => <RowControlModule moduleId="widgets" pageId="region" params={{ regionKey: "north" }} /> },
  { source: "@jini-ai/admin/dist/screens/taxonomy/TaxonomyTermList.js:57", name: "Taxonomy headers", rowSelector: ".jini-taxonomy-namespace-group-header",
    ready: () => screen.findByRole("heading", { name: "Category north" }), view: () => <Taxonomy useTaxonomyHook={taxonomyController} /> },
  { source: "@jini-ai/admin/dist/screens/taxonomy/TaxonomyTermList.js:94", name: "Terms in different taxonomies", rowSelector: ".jini-taxonomy-term-list > li",
    ready: () => screen.findByRole("heading", { name: "Category north" }), view: () => <Taxonomy useTaxonomyHook={taxonomyController} /> },
  { source: "@jini-ai/admin/dist/redirects/react/pages/RedirectsPage.js", ...table({ name: "Redirects",
    view: () => <RowControlModule moduleId="redirects" pageId="list" /> }) },
  { source: "@jini-ai/admin/dist/screens/email/EmailTemplatesTab.js:33,45", ...table({ name: "Email templates", view: () => <EmailTemplatesTab locale="en" controller={{
    view: { kind: "loaded", data: { templates } }, error: null, creating: false, create: vi.fn(async () => {}),
    renaming: null, startRename: vi.fn(), setRenameName: vi.fn(), confirmRename: vi.fn(async () => {}), pendingTrash: null,
    setPendingTrash: vi.fn(), trashing: false, confirmTrash: vi.fn(async () => {}),
  }} /> }) },
  { source: "@jini-ai/integrations/dist/react/credentials/OtherCredentialsSection.js:64,76", name: "Other connection credentials",
    rowSelector: 'section[data-agent-element^="security-other-credentials-external-mcp-"]',
    view: () => <OtherCredentialsFixture />, ready: () => screen.findAllByRole("heading", { name: /^Editor/ }) },
  { source: "@jini-ai/admin/dist/security/host/AccessTokenRows.js:78", name: "Access Tokens", rowSelector: "details.access-tokens-row-done",
    view: () => <AccessTokenFixture />, ready: async () => {
      const summaries = await screen.findAllByText("Studio", { exact: true });
      for (const summary of summaries) summary.closest("details")?.setAttribute("open", "");
    } },
];

async function inspect({ fixture }: { fixture: ListFixture }, _optional = {}) {
  const { container } = render(fixture.view());
  await act(async () => { await vi.dynamicImportSettled(); });
  await fixture.ready();
  // Dialogs can be mounted outside render’s container by the active UI kit.
  const root = fixture.scope ? screen.getByRole(fixture.scope) : container;
  const rows = [...root.querySelectorAll<HTMLElement>(fixture.rowSelector)];
  expect(rows, `${fixture.name} must render every fixture row`).toHaveLength(fixture.rowCount ?? 2);
  const result = inspectRowControls({ root, rows }, { exposeRow: fixture.exposeRow });
  for (const names of result.rowNames) {
    expect(names, `${fixture.name} must render actions on both rows`).not.toHaveLength(0);
    expect(names, `${fixture.name} has an unnamed action`).not.toContain("");
  }
  return result;
}

it.each(hostLists)("$name gives controls on similar rows distinct accessible names", async fixture => {
  expect((await inspect({ fixture })).duplicates).toEqual([]);
});

for (const fixture of engineLists) {
  it(`${fixture.name} reports repeated names from the installed engine`, async ({ annotate }) => {
    const { duplicates } = await inspect({ fixture });
    if (duplicates.length) {
      const finding = `${fixture.source} (${fixture.name}) ${duplicates.join(", ")}`;
      await annotate(finding, "warning");
      console.info(finding);
    }
  });
}
