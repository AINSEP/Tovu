import type { Seeded } from "./ui-pass.seed.js";

/** @file Every screen the pass photographs, busiest first. `first` is the proving batch. */
export interface Screen {
  name: string;
  url: string | ((seeded: Seeded) => string);
  /** API paths to fail for the error state. */
  fail?: RegExp;
  /** List screens are also photographed before anything is seeded. */
  list?: boolean;
  /** Response to mock for an empty state where first boot already has rows. */
  emptyMock?: { path: RegExp; body: unknown };
}

const s = (name: string, url: Screen["url"], extra: Partial<Screen> = {}): Screen => ({ name, url, ...extra });
const id = (key: string) => (seeded: Seeded) => seeded.ids[key] ?? "missing";

export const FIRST: Screen[] = [
  s("posts", "/admin/posts", { list: true, fail: /\/posts(\?|$)/, emptyMock: { path: /\/posts(\?|$)/, body: { posts: [] } } }),
  s("pages", "/admin/pages", { list: true, fail: /\/pages(\?|$)/, emptyMock: { path: /\/pages(\?|$)/, body: { posts: [] } } }),
  s("post-editor", (x) => `/admin/posts/${id("post")(x)}`, { fail: /\/posts\/[^/?]+(\?|$)/ }),
  s("post-editor-long", (x) => `/admin/posts/${id("longPost")(x)}`),
  s("page-editor", (x) => `/admin/pages/${id("page")(x)}`, { fail: /\/pages\/[^/?]+(\?|$)/ }),
  s("page-editor-long", (x) => `/admin/pages/${id("longPage")(x)}`),
  s("media", "/admin/media", { list: true, fail: /\/media(\/grid)?(\?|$)/ }),
  s("themes", "/admin/themes", { list: true, fail: /\/themes(\?|$)/ }),
  s("sites", "/admin/sites", { list: true, fail: /\/sites(\?|$)/ }),
  s("import-export", "/admin/import-export", { fail: /\/(sites|export|import)[^?]*(\?|$)/ }),
  s("deployment", "/admin/deployment", { fail: /\/deploy[^?]*(\?|$)/ }),
  s("ai-assistant", "/admin/ai-assistant", { fail: /\/assistant[^?]*(\?|$)/ }),
];

const simple = (name: string, path = `/admin/${name}`, fail = new RegExp(`/${name}[^?]*(\\?|$)`)) => s(name, path, { list: true, fail });

export const REST: Screen[] = [
  simple("plugins", "/admin/addons/plugins"),
  simple("agent-plugins", "/admin/addons/agent-plugins"),
  simple("skills", "/admin/addons/skills"),
  simple("integrations", "/admin/addons/integrations", /\/(providers|integrations|webhooks|mcp)[^?]*(\?|$)/),
  simple("settings", "/admin/settings"),
  ...["execution", "instructions", "notifications", "privacy", "appearance", "language", "interface", "memory", "workspace", "about"]
    .map((tab) => s(`settings-${tab}`, `/admin/settings?tab=${tab}`)),
  s("overview", "/admin/dashboard"),
  simple("routines"),
  simple("library"),
  simple("collections", "/admin/collections", /\/content-types(\?|$)/),
  s("collection-entries", "/admin/collections/made_up_recipes", { fail: /\/entries(\?|$)/ }),
  s("collection-entry-editor", "/admin/collections/made_up_recipes/made-up-entry-2"),
  simple("menus"),
  s("menu-editor", (x) => `/admin/menus/${id("menu")(x)}`),
  simple("widgets"),
  s("widget-editor", (x) => `/admin/widgets/${id("widget")(x)}`),
  s("widget-regions", "/admin/widgets/regions"),
  s("widget-region-editor", "/admin/widgets/regions/made-up-sidebar"),
  simple("taxonomy"),
  simple("forms"),
  s("form-builder", (x) => `/admin/forms/${id("form")(x)}`),
  s("form-submissions", (x) => `/admin/forms/${id("form")(x)}/submissions`),
  simple("users"),
  s("change-password", "/admin/users/change-password"),
  simple("authentication"),
  simple("roles"),
  simple("members"),
  simple("comments"),
  simple("admin-ui"),
  simple("playground"),
  simple("database"),
  simple("recovery"),
  simple("storage"),
  simple("source-control"),
  simple("access-tokens", "/admin/access-tokens", /\/(access-tokens|tokens|secrets|credentials)[^?]*(\?|$)/),
  simple("observability"),
  simple("activity-log"),
  simple("consent"),
  simple("email"),
  simple("trash"),
  simple("seo"),
  simple("redirects"),
  simple("analytics"),
  simple("newsletter"),
  s("orders", "/admin/orders"),
  s("products", "/admin/products"),
  s("subscriptions", "/admin/subscriptions"),
  s("billing", "/admin/billing"),
  s("not-found", "/admin/no-such-screen"),
];
