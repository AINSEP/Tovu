import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AdminNavGroup } from "@jini-ai/admin/core";
import { isPanelAccessible, withoutInaccessiblePanels } from "@jini-ai/core/admin-runtime";

import { ADMIN_PANELS } from "../../panels";
import { getNav } from "../../nav";

/**
 * @file The admin nav hides a section the signed-in operator cannot use, and a direct URL to one
 * reports "no access" instead of mounting a screen whose first read 403s.
 *
 * Affordance only: every route still re-checks server-side (`identity/authorize.ts`), so these
 * tests pin the UX contract, not an authorization boundary.
 */

/** The built-in editor role's grants (Jini `user-management/src/server/seed.ts`,
 *  `BUILTIN_EDITOR_PERMISSIONS`) — the role the E2E pass found seeing Users and Roles. */
const EDITOR = ["content.read", "content.write", "content.publish", "content.delete", "media.read", "media.upload", "media.update", "media.delete", "theme.set"];
const OWNER = ["*"];

function navIds(groups: readonly AdminNavGroup[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

describe("isPanelAccessible", () => {
  it("shows every panel while the operator's permissions are not known yet", () => {
    expect(isPanelAccessible({ panel: { anyOfPermissions: ["role.manage"] }, permissions: undefined })).toBe(true);
  });

  it("shows a panel that declares no permission", () => {
    expect(isPanelAccessible({ panel: {}, permissions: [] })).toBe(true);
  });

  it("shows a panel when the operator holds any one of its permissions", () => {
    const users = { anyOfPermissions: ["user.manage", "member.manage"] };
    expect(isPanelAccessible({ panel: users, permissions: ["member.manage"] })).toBe(true);
    expect(isPanelAccessible({ panel: users, permissions: ["user.manage"] })).toBe(true);
  });

  it("hides a panel when the operator holds none of its permissions", () => {
    expect(isPanelAccessible({ panel: { anyOfPermissions: ["user.manage", "member.manage"] }, permissions: EDITOR })).toBe(false);
  });

  it("shows every panel to the owner wildcard", () => {
    expect(isPanelAccessible({ panel: { anyOfPermissions: ["role.manage"] }, permissions: OWNER })).toBe(true);
  });
});

describe("withoutInaccessiblePanels over the real nav", () => {
  it("hides Users and Roles & Permissions from an editor and keeps the content rows", () => {
    const ids = navIds(withoutInaccessiblePanels({ groups: getNav(), panels: ADMIN_PANELS, permissions: EDITOR }));

    // Positive controls first, so the negatives cannot pass because the nav came back empty.
    expect(ids).toEqual(expect.arrayContaining(["dashboard", "pages", "posts", "media", "themes", "trash"]));
    expect(ids).not.toContain("users");
    expect(ids).not.toContain("roles");
    // Every Integrations tab with a read (External MCP, Always allow, Webhooks) checks
    // admin.integrations.manage, which the editor lacks.
    expect(ids).not.toContain("providers");
  });

  it("shows the owner every row, unchanged", () => {
    const groups = getNav();
    expect(withoutInaccessiblePanels({ groups, panels: ADMIN_PANELS, permissions: OWNER })).toEqual(groups);
  });

  it("returns the nav untouched while permissions are unknown", () => {
    const groups = getNav();
    expect(withoutInaccessiblePanels({ groups, panels: ADMIN_PANELS, permissions: undefined })).toBe(groups);
  });

  it("drops a group whose every row is hidden, and keeps the ungrouped top row first", () => {
    const groups: readonly AdminNavGroup[] = [
      { items: [{ id: "dashboard", href: "/", label: "Overview" }] },
      { label: "People", items: [{ id: "roles", href: "/roles", label: "Roles & Permissions" }] },
      { label: "Content", items: [{ id: "posts", href: "/posts", label: "Posts" }] },
    ];

    const filtered = withoutInaccessiblePanels({ groups, panels: ADMIN_PANELS, permissions: EDITOR });

    expect(filtered.map((group) => group.label)).toEqual([undefined, "Content"]);
  });

  it("keeps a row whose id names no registered panel", () => {
    const groups: readonly AdminNavGroup[] = [{ items: [{ id: "not-a-panel", href: "/x", label: "X" }] }];
    expect(navIds(withoutInaccessiblePanels({ groups, panels: ADMIN_PANELS, permissions: [] }))).toEqual(["not-a-panel"]);
  });
});

/** The direct-URL decision `App.tsx`'s `gatedRouteElement` makes: the routed panel's declaration, `{}` for none. */
function gate(input: { panelId: string | null; permissions: readonly string[] | undefined }): "allowed" | "denied" {
  const panel = ADMIN_PANELS.find((candidate) => candidate.id === (input.panelId ?? "dashboard")) ?? {};
  return isPanelAccessible({ panel, permissions: input.permissions }) ? "allowed" : "denied";
}

describe("the direct-URL gate over the real panels", () => {
  it("denies an editor's direct visit to Users and Roles", () => {
    expect(gate({ panelId: "users", permissions: EDITOR })).toBe("denied");
    expect(gate({ panelId: "roles", permissions: EDITOR })).toBe("denied");
  });

  it("allows the owner everywhere and the editor on Posts", () => {
    expect(gate({ panelId: "roles", permissions: OWNER })).toBe("allowed");
    expect(gate({ panelId: "posts", permissions: EDITOR })).toBe("allowed");
  });

  it("allows the dashboard fallback and an unregistered id, which have no permission to check", () => {
    expect(gate({ panelId: null, permissions: [] })).toBe("allowed");
    expect(gate({ panelId: "not-a-panel", permissions: [] })).toBe("allowed");
  });
});

/**
 * The permission ids on `panels.tsx` must be the ones the server checks. The server's ids are not
 * importable here (they live as literals inside `apps/website` route handlers, and the admin build
 * must not depend on server code), so this map names, per gated panel, the file holding the check
 * for that panel's landing read. The test reads each file and requires every declared id to appear
 * in it as a string literal. Adding a permission to a panel without an entry here fails the first
 * test below; renaming a server permission fails the second.
 */
const ROUTES = "../../../../website/src/server/inbound/admin-http/routes";
/** Route specs that moved into `@jini-ai/cms` (ex5-fnd-routes): their permission literal now lives in
 *  the package's built route module, which ships in `dist/` for both linked and registry installs.
 *  Used only for a built file the package does not export (SEO's `shared.js`); every exported spec
 *  resolves through `cmsRoute` below. */
const CMS_ROUTES = "../../../node_modules/@jini-ai/cms/dist/admin-http/routes";
/** Users/roles route specs that moved into `@jini-ai/user-management` (w3-rtfnd T7, rv1123l). */
const USER_ROUTES = "../../../node_modules/@jini-ai/user-management/dist/admin-http/routes";
// Routes that left the host as `@jini-ai/cms` route specs: the literal is in the spec's built file
// (or the `shared.js` beside it that holds that feature's permission guard).
const requireFromHere = createRequire(import.meta.url);
const cmsRoute = (spec: string, file: string): string =>
  join(dirname(requireFromHere.resolve(`@jini-ai/cms/admin-http/routes/${spec}`)), file);
const PLUGIN_PERMISSION_ALIASES = "../../../../website/src/features/identity/permission-aliases.ts";
const SERVER_EVIDENCE: Record<string, string> = {
  sites: `${ROUTES}/system/sites.ts`,
  // `pages/list` authorizes through `authorizePageRead`; the literal lives in its shared module.
  pages: `${CMS_ROUTES}/pages/shared.js`,
  // The posts read routes are Jini specs now; their `content.read` check lives in the built guard they share.
  posts: "../../../node_modules/@jini-ai/cms/dist/admin-http/routes/posts/shared.js",
  // The media list is a Jini spec behind `mountAdminJsonRoute` now; `media.read` ships in the package.
  media: "@jini-ai/cms/admin-http/routes/media/list",
  // Library lists `media?kind=document` through the same route and permission.
  library: "@jini-ai/cms/admin-http/routes/media/list",
  collections: cmsRoute("content-types/list", "list.js"),
  menus: cmsRoute("menus/list", "list.js"),
  taxonomy: cmsRoute("taxonomy/list", "shared.js"),
  forms: cmsRoute("forms/list", "shared.js"),
  users: `${USER_ROUTES}/users/list.js`,
  // `users/list-roles` authorizes through `authorizeRoleManage`; the literal lives in its shared module.
  roles: `${USER_ROUTES}/users/access-shared.js`,
  // `members/list` authorizes through the members shared module, which holds the literal.
  members: `${CMS_ROUTES}/members/shared.js`,
  comments: cmsRoute("comments/moderation-queue", "moderation-queue.js"),
  themes: `${CMS_ROUTES}/themes/list.js`,
  appearance: `${CMS_ROUTES}/themes/list.js`,
  // These two routes ask for `admin.plugins.read`; the server answers it from the `plugin.read` grant.
  plugins: PLUGIN_PERMISSION_ALIASES,
  "agent-plugins": PLUGIN_PERMISSION_ALIASES,
  skills: `${CMS_ROUTES}/skills/list.js`,
  database: `${CMS_ROUTES}/database/timeline.js`,
  recovery: `${CMS_ROUTES}/recovery/status.js`,
  deployment: `${CMS_ROUTES}/system/deployment-overview.js`,
  // The observability-status route is a Jini spec now; its permission literal ships in the package.
  observability: "@jini-ai/cms/admin-http/routes/system/observability-status",
  email: `${CMS_ROUTES}/system/mail-status.js`,
  settings: `${CMS_ROUTES}/settings/get-effective.js`,
  consent: `${CMS_ROUTES}/consent/routes.js`,
  // The storage report/cleanup mounts name `storage.manage` on their session-credential gate (the Jini
  // spec's own `authorize` asks for the same id); the owner-id check behind it has no permission literal.
  storage: "../../../../website/src/server/runtime/composition/modules/storage-routes.ts",
  // `trash/list.ts` checks `TRASH_READ_PERMISSION`; the literal lives where that constant is defined.
  trash: "../../../../website/src/features/trash/permissions.ts",
  // `seo/get-settings` authorizes through the seo shared module, which holds the literal.
  seo: `${CMS_ROUTES}/seo/shared.js`,
  redirects: cmsRoute("redirects/list", "shared.js"),
  // The recent-hits route is a Jini spec behind `mountAdminJsonRoute` now; `analytics.read` ships in the package.
  analytics: "@jini-ai/analytics/admin-http/routes/recent-hits",
  // The active OAuth mounts bind the same permission as the landing External MCP specs. The
  // extract2-admin-http merge moved `routes/external-mcp/oauth.ts` into the runtime composition.
  providers: "../../../../website/src/server/runtime/composition/admin-http/external-mcp-oauth.ts",
  // The routable-only webhook deliveries drill-down (`/admin/integrations/:subscriptionId`).
  integrations: `${CMS_ROUTES}/integrations/shared.js`,
};

const here = dirname(fileURLToPath(import.meta.url));
const gated = ADMIN_PANELS.filter((panel) => (panel.anyOfPermissions ?? []).length > 0);

describe("panel permission ids match the server's checks", () => {
  it("names a server file for exactly the panels that declare permissions", () => {
    expect(gated.map((panel) => panel.id).sort()).toEqual(Object.keys(SERVER_EVIDENCE).sort());
  });

  it.each(gated.map((panel) => [panel.id, panel.anyOfPermissions ?? []] as const))(
    "%s declares only ids its server route checks",
    (panelId, permissions) => {
      const evidence = SERVER_EVIDENCE[panelId] ?? "";
      const file = evidence.startsWith("@jini-ai/") ? createRequire(import.meta.url).resolve(evidence) : resolve(here, evidence);
      const source = readFileSync(file, "utf8");
      for (const permission of permissions) expect(source).toMatch(new RegExp(`["']${permission.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`));
    },
  );
});

describe("the plugin panels and the permission a role can hold", () => {
  /** Jini `user-management/src/server/seed.ts`, `BUILTIN_VIEWER_PERMISSIONS`. */
  const VIEWER = ["content.read", "changeset.read", "plugin.read"];

  it.each(["plugins", "agent-plugins"])("opens %s for a viewer and not for an editor", (panelId) => {
    expect(gate({ panelId, permissions: VIEWER })).toBe("allowed");
    expect(gate({ panelId, permissions: EDITOR })).toBe("denied");
  });

  it.each(["plugins", "agent-plugins"])("%s is answered from the grant the panel declares", (panelId) => {
    const route = readFileSync(resolve(here, `${CMS_ROUTES}/${panelId}/list.js`), "utf8");
    expect(route).toMatch(/["']admin\.plugins\.read["']/);
    expect(readFileSync(resolve(here, PLUGIN_PERMISSION_ALIASES), "utf8")).toMatch(/\["admin\.plugins\.read", "plugin\.read"\]/);
  });
});
