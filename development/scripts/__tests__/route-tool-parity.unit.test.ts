import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { checkToolInvokeImports, scanAdminRequestSites, withoutQueryString } from "../lib/route-tool-control-sources.js";
import { listRoutes, mountPathOf, resolveRoute, type RouterLayer } from "../lib/admin-route-walk.js";
import {
  checkStrictParity,
  classifyParity,
  hasProblems,
  isValidChatlessReason,
  routeTokens,
  seedParity,
  suggestChatless,
  suggestTools,
  type ParityFile,
  type ParityTool,
} from "../lib/route-tool-parity.js";

/**
 * @file The route <-> chat-tool parity classifier and seeder (`lib/route-tool-parity.ts`) on a fake
 * route list and a fake tool list, plus the shared router walk (`lib/admin-route-walk.ts`) on a fake
 * Express 4 stack. No app boot: the gate script is the only thing that touches the real app.
 */

const WS = "/api/admin/v1/workspaces/:workspaceId";
const ROUTES = [
  { method: "GET", path: `${WS}/forms` },
  { method: "DELETE", path: `${WS}/forms/:formId` },
  { method: "POST", path: `${WS}/change-sets/:changeSetId/revert` },
  { method: "POST", path: "/api/admin/v1/auth/boot-session" },
  { method: "GET", path: `${WS}/posts` },
];
const TOOLS: ParityTool[] = [
  { id: "forms_list_submissions", readOnly: true },
  { id: "forms_create_definition", readOnly: false },
  { id: "forms_set_definition_status", readOnly: false },
  { id: "change_sets_list", readOnly: true },
  { id: "change_sets_revert", readOnly: false },
  { id: "content_post_search", readOnly: true },
  { id: "trash_item", readOnly: false },
  { id: "taxonomy_create_term", readOnly: false },
  { id: "sites_list", readOnly: true },
  { id: "system_get_mail_status", readOnly: true },
];
const TOOL_IDS = new Set(TOOLS.map((t) => t.id));

test("classifyParity buckets each live route by its entry shape", () => {
  const file: ParityFile = {
    routes: {
      [`GET ${WS}/forms`]: { tools: ["forms_list_submissions"] },
      [`DELETE ${WS}/forms/:formId`]: { gap: "no forms delete tool" },
      "POST /api/admin/v1/auth/boot-session": { chatless: "auth-session" },
      [`POST ${WS}/change-sets/:changeSetId/revert`]: { tools: [], suggested: ["change_sets_revert"] },
    },
  };
  const report = classifyParity({ routes: ROUTES, toolIds: TOOL_IDS, file });
  assert.equal(report.routes, 5);
  assert.deepEqual(report.covered, [`GET ${WS}/forms`]);
  assert.deepEqual(report.gaps, [`DELETE ${WS}/forms/:formId`]);
  assert.deepEqual(report.chatless, ["POST /api/admin/v1/auth/boot-session"]);
  assert.deepEqual(report.untriaged, [`POST ${WS}/change-sets/:changeSetId/revert`]);
  assert.deepEqual(report.unknownRoutes, [`GET ${WS}/posts`]);
  assert.equal(hasProblems(report), true, "an unclassified live route is a problem");
});

test("classifyParity reports stale entries, unknown tool ids, bad reasons and malformed entries", () => {
  const file = {
    routes: {
      [`GET ${WS}/forms`]: { tools: ["forms_list_submissions", "forms_delete_definition"] },
      [`DELETE ${WS}/forms/:formId`]: { chatless: "because" },
      "POST /api/admin/v1/auth/boot-session": { chatless: "covered-by-generic:no_such_tool" },
      [`POST ${WS}/change-sets/:changeSetId/revert`]: { tools: ["change_sets_revert"], gap: "both" },
      [`GET ${WS}/posts`]: { note: "no shape" },
      "GET /api/admin/v1/gone": { tools: ["trash_item"] },
    },
  };
  const report = classifyParity({ routes: ROUTES, toolIds: TOOL_IDS, file });
  assert.deepEqual(report.staleEntries, ["GET /api/admin/v1/gone"]);
  assert.deepEqual(report.unknownToolIds, [
    { route: `GET ${WS}/forms`, toolId: "forms_delete_definition" },
    { route: "POST /api/admin/v1/auth/boot-session", toolId: "no_such_tool" },
  ]);
  assert.deepEqual(report.badReasons, [{ route: `DELETE ${WS}/forms/:formId`, reason: "because" }]);
  assert.deepEqual(report.malformed.map((m) => m.route), [`POST ${WS}/change-sets/:changeSetId/revert`, `GET ${WS}/posts`]);
  assert.deepEqual(report.unknownRoutes, []);
});

test("a fully classified, in-step file has no problems even with gaps and untriaged entries", () => {
  const file: ParityFile = {
    routes: Object.fromEntries(ROUTES.map((r) => [`${r.method} ${r.path}`, { tools: [] }])),
  };
  const report = classifyParity({ routes: ROUTES, toolIds: TOOL_IDS, file });
  assert.equal(report.untriaged.length, 5);
  assert.equal(hasProblems(report), false);
});

const FORM_LIST = `GET ${WS}/forms`;
const FORM_DELETE = `DELETE ${WS}/forms/:formId`;
const KNOWN_DEBT = {
  routes: {
    [FORM_LIST]: { chatless: "intentional:manual review" },
    [FORM_DELETE]: { gap: "no forms delete tool" },
  },
};

test("strict parity rejects equal-count swaps between debt buckets", () => {
  const file = { routes: {
    [FORM_LIST]: { gap: "no forms list tool" },
    [FORM_DELETE]: { chatless: "intentional:manual review" },
  } };
  const { problems } = checkStrictParity({ routes: ROUTES.slice(0, 2), toolIds: TOOL_IDS, file, base: KNOWN_DEBT });
  assert.deepEqual(problems, [`new gap: ${FORM_LIST}`, `new intentional exemption: ${FORM_DELETE}`]);
});

test("strict parity rejects a route rename carrying a gap at the same count", () => {
  const renamed = { method: "DELETE", path: `${WS}/forms/:id` };
  const file = { routes: {
    [FORM_LIST]: KNOWN_DEBT.routes[FORM_LIST],
    [`DELETE ${renamed.path}`]: { gap: "no forms delete tool" },
  } };
  const { problems } = checkStrictParity({ routes: [ROUTES[0]!, renamed], toolIds: TOOL_IDS, file, base: KNOWN_DEBT });
  assert.deepEqual(problems, [`new gap: DELETE ${renamed.path}`]);
});

test("strict parity accepts unchanged debt and debt removal", () => {
  const required = { routes: ROUTES.slice(0, 2), toolIds: TOOL_IDS, base: KNOWN_DEBT };
  assert.deepEqual(checkStrictParity({ ...required, file: KNOWN_DEBT }).problems, []);
  const file = { routes: { [FORM_LIST]: { tools: ["forms_list_submissions"] } } };
  assert.deepEqual(checkStrictParity({ ...required, routes: ROUTES.slice(0, 1), file }).problems, []);
});

test("strict parity fails closed with missing or malformed base data", () => {
  const required = { routes: ROUTES.slice(0, 2), toolIds: TOOL_IDS, file: KNOWN_DEBT };
  for (const base of [null, {}, { routes: [] }]) {
    assert.deepEqual(checkStrictParity({ ...required, base }).problems, ["Base parity file must contain a routes object"]);
  }
  const base = { routes: { [FORM_DELETE]: { gap: 1 } } };
  assert.deepEqual(checkStrictParity({ ...required, base }).problems, [`Invalid base parity entry: ${FORM_DELETE}`]);
});

test("strict parity identifies every live validation failure bucket", () => {
  const revert = `POST ${WS}/change-sets/:changeSetId/revert`;
  const boot = "POST /api/admin/v1/auth/boot-session";
  const posts = `GET ${WS}/posts`;
  const stale = "GET /api/admin/v1/gone";
  const file = { routes: {
    [FORM_DELETE]: { tools: [], suggested: ["trash_item"] },
    [revert]: { tools: ["no_such_tool"] },
    [boot]: { chatless: "intentional:  " },
    [posts]: { tools: "content_post_search" },
    [stale]: { tools: ["trash_item"] },
  } };
  const { problems } = checkStrictParity({ routes: ROUTES, toolIds: TOOL_IDS, file, base: KNOWN_DEBT });
  assert.equal(problems.length, 6);
  for (const expected of [
    `unclassified route: ${FORM_LIST}`, `untriaged route: ${FORM_DELETE}`, `stale entry: ${stale}`,
    `unknown tool ID: ${revert} -> no_such_tool`, `invalid chatless reason: ${boot}: intentional:  `,
    `malformed entry: ${posts}`,
  ]) {
    assert.ok(problems.some((problem) => problem.startsWith(expected)), expected);
  }
});

test("strict parity reports non-object entries and conflicting classification fields", () => {
  for (const entry of [null, [], { tools: [], gap: "both" }, { chatless: true }, { gap: " " }]) {
    const file = { routes: { [FORM_LIST]: entry } };
    const { problems } = checkStrictParity({ routes: ROUTES.slice(0, 1), toolIds: TOOL_IDS, file, base: KNOWN_DEBT });
    assert.equal(problems.length, 1);
    assert.ok(problems[0]?.startsWith(`malformed entry: ${FORM_LIST}`));
  }
});

test("isValidChatlessReason accepts the fixed list and the two prefixed forms only", () => {
  for (const ok of ["auth-session", "ui-only-asset", "streaming-transport", "internal-health", "binary-ingress", "bytes-download", "inbound-callback", "secret-once", "covered-by-generic:trash_item", "intentional:owner-only"]) {
    assert.equal(isValidChatlessReason(ok), true, ok);
  }
  for (const bad of ["", "auth", "intentional:", "covered-by-generic:"]) assert.equal(isValidChatlessReason(bad), false, bad);
});

test("routeTokens drops noise and params, splits kebab segments, stems plurals", () => {
  assert.deepEqual(routeTokens(`${WS}/change-sets/:changeSetId/revert`), ["change", "set", "revert"]);
  assert.deepEqual(routeTokens("/api/admin/v1/taxonomy/:taxonomyId/terms"), ["taxonomy", "term"]);
  assert.deepEqual(routeTokens(`${WS}/entries`), ["entry"]);
});

test("suggestTools stays inside the route's feature and prefers the verb-matching tool", () => {
  assert.deepEqual(suggestTools({ method: "POST", path: `${WS}/change-sets/:changeSetId/revert` }, TOOLS), ["change_sets_revert"]);
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/forms` }, TOOLS), ["forms_list_submissions"]);
  assert.deepEqual(suggestTools({ method: "DELETE", path: `${WS}/forms/:formId` }, TOOLS), [], "no forms delete tool, and trash_item is another feature");
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/widgets` }, TOOLS), []);
});

test("suggestTools never offers a non-delete tool for a delete, and treats system/ as a namespace", () => {
  assert.deepEqual(suggestTools({ method: "DELETE", path: "/api/admin/v1/taxonomy/terms/:id" }, TOOLS), []);
  assert.deepEqual(suggestTools({ method: "POST", path: "/api/admin/v1/taxonomy/terms/:id/delete" }, TOOLS), []);
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/system/sites` }, TOOLS), ["sites_list"]);
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/system/mail-status` }, TOOLS), ["system_get_mail_status"]);
});

test("suggestTools needs a word past the feature segment when the path has one, and follows feature aliases", () => {
  // `change-sets` is one feature segment; the GET picks the read-only tool, not the revert.
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/change-sets` }, TOOLS), ["change_sets_list"]);
  assert.deepEqual(suggestTools({ method: "GET", path: `${WS}/forms/:formId/schema` }, TOOLS), []);
  const webhooks = [{ id: "webhooks_create_subscription", readOnly: false }];
  assert.deepEqual(suggestTools({ method: "POST", path: `${WS}/integrations/subscriptions` }, webhooks), ["webhooks_create_subscription"]);
});

test("suggestChatless flags only auth and streaming shapes", () => {
  assert.equal(suggestChatless({ method: "POST", path: "/api/admin/v1/auth/boot-session" }), "auth-session");
  assert.equal(suggestChatless({ method: "GET", path: `${WS}/runs/:runId/events` }), "streaming-transport");
  assert.equal(suggestChatless({ method: "GET", path: `${WS}/forms` }), undefined);
});

test("seedParity adds missing routes, refreshes untriaged ones, keeps classified and stale entries, sorts keys", () => {
  const file: ParityFile = {
    _about: "kept",
    routes: {
      [`GET ${WS}/forms`]: { chatless: "intentional:test" },
      [`POST ${WS}/change-sets/:changeSetId/revert`]: { tools: [], suggested: ["old"], note: "keep me" },
      "GET /api/admin/v1/gone": { tools: ["trash_item"] },
    },
  };
  const seeded = seedParity({ routes: ROUTES, tools: TOOLS, file });
  assert.equal(seeded._about, "kept");
  assert.deepEqual(seeded.routes[`GET ${WS}/forms`], { chatless: "intentional:test" });
  assert.deepEqual(seeded.routes[`POST ${WS}/change-sets/:changeSetId/revert`], { tools: [], suggested: ["change_sets_revert"], note: "keep me" });
  assert.deepEqual(seeded.routes["POST /api/admin/v1/auth/boot-session"], { tools: [], suggestedChatless: "auth-session" });
  assert.deepEqual(seeded.routes["GET /api/admin/v1/gone"], { tools: ["trash_item"] });
  assert.deepEqual(Object.keys(seeded.routes), [
    "POST /api/admin/v1/auth/boot-session",
    "GET /api/admin/v1/gone",
    `POST ${WS}/change-sets/:changeSetId/revert`,
    `GET ${WS}/forms`,
    `DELETE ${WS}/forms/:formId`,
    `GET ${WS}/posts`,
  ]);
  const report = classifyParity({ routes: ROUTES, toolIds: TOOL_IDS, file: seeded });
  assert.deepEqual(report.unknownRoutes, []);
});

// --- shared router walk on a fake Express 4 stack -----------------------------------------------

function routeLayer(path: string, methods: Record<string, boolean>): RouterLayer {
  return { match: (p) => p === path, route: { path, methods }, handle: {} };
}

test("listRoutes flattens routes and nested routers with their mount path", () => {
  const nested: RouterLayer = {
    match: (p) => p.startsWith("/api/x/"),
    regexp: /^\/api\/x\/(?:([^\/]+?))\/?(?=\/|$)/i,
    keys: [{ name: "ws" }],
    handle: { stack: [routeLayer("/items", { get: true, post: true })] },
  };
  const stack: RouterLayer[] = [
    { match: () => true, handle: {} },
    routeLayer("/api/admin/v1/a", { get: true }),
    routeLayer("/api/admin/v1/b", { _all: true }),
    nested,
  ];
  assert.deepEqual(listRoutes(stack), [
    { method: "GET", path: "/api/admin/v1/a" },
    { method: "ALL", path: "/api/admin/v1/b" },
    { method: "GET", path: "/api/x/:ws/items" },
    { method: "POST", path: "/api/x/:ws/items" },
  ]);
  assert.equal(mountPathOf({ match: () => true, regexp: /^\/?(?=\/|$)/i, handle: {} }), "");
});

test("resolveRoute tells ok, wrong-method and no-route apart", () => {
  const stack = [routeLayer("/a", { get: true })];
  assert.equal(resolveRoute(stack, "GET", "/a"), "ok");
  assert.equal(resolveRoute(stack, "POST", "/a"), "wrong-method");
  assert.equal(resolveRoute(stack, "GET", "/b"), "no-route");
});

const DEPLOY_TOOLS = {
  "PATCH /email-templates/:templateId": "email_template_rename",
  "GET /held-back-themes": "theme_list_held_back",
  "POST /held-back-themes/check": "theme_check_held_back",
  "POST /held-back-themes/restore": "theme_restore_held_back",
  "GET /system/sites/config": "sites_get_config",
  "PUT /system/sites/config": "sites_update_config",
  "PUT /system/sites/home": "sites_set_home",
  "POST /system/sites/:name/start": "sites_start_site",
  "POST /system/sites/:name/stop": "sites_stop_site",
  "POST /system/sites/:name/trash": "sites_trash_site",
  "POST /system/sites/trash/:id/restore": "sites_restore_site",
  "POST /system/sites/trash/:id/delete": "sites_delete_trashed_site",
  "GET /site-shares/static/options": "site_export_static_options",
  "GET /system/site-update/status": "site_update_check",
  "GET /media/:mediaId/where-used": "media_where_used",
  "GET /media/:mediaId/text": "library_read",
  "DELETE /media/providers/:providerId": "media_delete_provider_credential"
};

const HUMAN_ROUTES = {
  "POST /held-back-themes/restore/approval": [
    "theme_check_held_back",
    "theme_restore_held_back"
  ],
  "GET /system/assistant-full-cli": [
    "assistant_admin_screen_link"
  ],
  "PUT /system/assistant-full-cli": [
    "assistant_admin_screen_link",
    "admin.set_agent_personal_mcp"
  ],
  "GET /system/assistant-permanent-deletes": [
    "assistant_admin_screen_link"
  ],
  "PUT /system/assistant-permanent-deletes": [
    "assistant_admin_screen_link"
  ],
  "POST /site-shares/:shareId/acknowledge": [
    "site_share_create"
  ],
  "GET /mcp-servers/:serverId/oauth/shared": [
    "content_read.external_mcp",
    "assistant_admin_screen_link"
  ],
  "DELETE /mcp-servers/:serverId/oauth/shared": [
    "content_read.external_mcp",
    "assistant_admin_screen_link"
  ],
  "POST /mcp-servers/:serverId/oauth/shared": [
    "content_read.external_mcp",
    "assistant_admin_screen_link"
  ]
};

function workspaceRouteId(id: string): string {
  const [method, path] = id.split(" ");
  return `${method} ${WS}${path}`;
}

function deployMapping(): ParityFile {
  return JSON.parse(readFileSync(new URL("../../parity/route-tool-parity.json", import.meta.url), "utf8"));
}

test("permission removal and the approval-card admin operations are covered", () => {
  const mapping = deployMapping();
  const permissionRemoval = workspaceRouteId("DELETE /policies/:policyId/permissions/:policyPermissionId");
  assert.deepEqual(mapping.routes[permissionRemoval]?.tools, ["admin.request_policy_permission_removal", "page.click"]);
  const covered: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["POST /api/admin/v1/api-keys/:id/revoke", ["identity_api_key_revoke"]],
    [workspaceRouteId("POST /assistant/execution/test-connection"), ["assistant_test_saved_provider_connection"]],
    [workspaceRouteId("POST /settings/definitions"), ["settings_write_definition", "settings_remove_definition"]],
  ];
  for (const [route, tools] of covered) {
    assert.deepEqual(mapping.routes[route]?.tools, tools, route);
    assert.equal(mapping.routes[route]?.gap, undefined, route);
    assert.equal(mapping.routes[route]?.chatless, undefined, route);
  }
  const savedCredentialProbe = Object.entries(mapping.controls ?? {}).find(([key]) =>
    key.includes("/assistant/execution/test-connection|") && key.endsWith("#stored-credential"));
  assert.equal(savedCredentialProbe?.[1].toolId, "assistant_test_saved_provider_connection", "the saved credential probe names its tool");
  assert.equal(savedCredentialProbe?.[1].gap, undefined, "the saved credential probe has no open gap");
});

test("strict parity closes the 26 deploy routes against the origin/main debt rules", () => {
  const mapping = deployMapping();
  const paths = [...Object.keys(DEPLOY_TOOLS), ...Object.keys(HUMAN_ROUTES)].map(workspaceRouteId);
  const file = { routes: Object.fromEntries(paths.map(path => [path, mapping.routes[path]])) };
  const base = { routes: Object.fromEntries(paths.map(path => [path, { gap: "Pending parity on the deploy branch." }])) };
  const routes = paths.map(id => {
    const [method, path] = id.split(" ");
    return { method: method!, path: path! };
  });
  const toolIds = new Set([...Object.values(DEPLOY_TOOLS), ...Object.values(HUMAN_ROUTES).flat()]);
  const { report, problems } = checkStrictParity({ file, base, routes, toolIds });
  assert.deepEqual(problems, []);
  assert.equal(report.covered.length, 17);
  assert.equal(report.chatless.length, 9);
  for (const [route, tool] of Object.entries(DEPLOY_TOOLS)) {
    assert.deepEqual(file.routes[workspaceRouteId(route)]?.tools, [tool]);
  }
});

test("grant settings, shared OAuth and credential acknowledgement remain human actions", () => {
  const { routes } = deployMapping();
  for (const [route, assistedBy] of Object.entries(HUMAN_ROUTES)) {
    const entry = routes[workspaceRouteId(route)];
    assert.equal(entry?.tools, undefined, route);
    assert.equal(entry?.chatless, "human-act", route);
    assert.deepEqual(entry?.assistedBy, assistedBy, route);
    assert.ok(entry?.reason?.trim(), route);
  }
});

test("human-act needs a reason and live assistant links without weakening the exact-route debt ratchet", () => {
  const route = ROUTES[0]!;
  const key = `${route.method} ${route.path}`;
  const classify = (entry: unknown) => classifyParity({ routes: [route], toolIds: TOOL_IDS, file: { routes: { [key]: entry } } });
  assert.equal(classify({ chatless: "human-act", reason: " ", assistedBy: [] }).malformed.length, 1);
  assert.deepEqual(classify({ chatless: "human-act", reason: "Owner click", assistedBy: ["missing"] }).unknownToolIds,
    [{ route: key, toolId: "missing" }]);
  assert.equal(classify({ chatless: "auth-session", reason: "Owner click", assistedBy: ["sites_list"] }).malformed.length, 1);
});

const CONTROL_ID = "request:example.ts|POST|/forms|create";
const PAGE_ID = "context:posts";
const controlInput = {
  routes: [], toolIds: TOOL_IDS,
  controls: {
    sources: new Map([[CONTROL_ID, "request"], [PAGE_ID, "context"]] as const),
    tools: new Map([["forms_create_definition", { surfaces: ["server"], inputSchema: {
      type: "object", properties: { title: { type: "string" } }, required: ["title"],
    } }], ["get_page_context", { surfaces: ["frontend"], inputSchema: { type: "object", properties: {} } }]]),
    contexts: new Map([[PAGE_ID, "route"]] as const),
  },
};
const writeControl = { toolId: "forms_create_definition", input: { title: "Contact" }, surface: "server",
  watch: "needs-binding", transport: "legacy" };
const pageControl = { toolId: "get_page_context", input: {}, surface: "frontend", watch: "ineligible", context: "route" };

function legacyRequest({ file = "example.ts", path, method = "PATCH", body = "name, enabled" }: {
  file?: string; path: string; method?: string; body?: string;
}, _optional = {}): string {
  const source = `authenticatedAdminRequest({ path: ${path}, method: "${method}", body: { ${body} } });`;
  const [site] = scanAdminRequestSites({ file, source });
  assert.ok(site?.kind === "request");
  return site.id;
}

function strictLegacyProblems({ before, after }: { before: readonly string[]; after: readonly string[] },
  { liveSources = after }: { liveSources?: readonly string[] } = {},
): string[] {
  const base = { routes: {}, controls: Object.fromEntries(before.map(id => [id, writeControl])) };
  const file = { routes: {}, controls: Object.fromEntries(after.map(id => [id, writeControl])) };
  const sources = new Map(liveSources.map(id => [id, id.startsWith("adapter:") ? "adapter" : "request"] as const));
  return checkStrictParity({ ...controlInput, controls: { ...controlInput.controls, sources }, file, base }).problems;
}

test("strict legacy counts survive path constant and parameter renames and reordered body keys", () => {
  const before = [legacyRequest({ path: '`${BACKUPS}/plan|preview`' }), legacyRequest({ path: "themePath({ themeId })" }),
    legacyRequest({ path: "IMPORTS" })];
  const after = [legacyRequest({ path: '`${BACKUP_ROOT}/plan|preview`', body: "enabled, name" }),
    legacyRequest({ path: "themePath({ id })" }), legacyRequest({ path: "IMPORT_ROOT" })];
  assert.notDeepEqual(after, before);
  assert.deepEqual(strictLegacyProblems({ before, after }), []);
});

test("strict legacy counts survive moving a request to another file", () => {
  const path = "SHARES";
  const before = [legacyRequest({ path, file: "site-transfer.ts" })];
  const after = [legacyRequest({ path, file: "transfers/site-transfer.ts" })];
  assert.notDeepEqual(after, before);
  assert.deepEqual(strictLegacyProblems({ before, after }), []);
});

test("strict legacy counts do not use adapter operation names as body keys", () => {
  const before = scanAdminRequestSites({ file: "example.ts", source: "createHttpMenuApi({ basePath: MENUS, transport });" });
  const after = scanAdminRequestSites({ file: "example.ts", source: "createHttpFormApi({ basePath: FORMS, transport });" });
  assert.equal(before.length, 1);
  assert.equal(after.length, 1);
  assert.deepEqual(strictLegacyProblems({ before: before.map(site => site.id), after: after.map(site => site.id) }), []);
});

test("strict legacy counts reject an additional request in an existing group", () => {
  const existing = legacyRequest({ path: '`${IMPORTS}/queued|preview`' });
  const added = legacyRequest({ path: "SHARES", file: "site-transfer.ts" });
  const problems = strictLegacyProblems({ before: [existing], after: [existing, added] });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^new legacy transport: PATCH\|[a-f0-9]{12} \(base 1, live 2\)$/);
});

test("strict legacy counts allow splitting a request into action rows", () => {
  const existing = legacyRequest({ path: "IMPORTS" });
  const before = [existing];
  const after = [`${existing}#a`, `${existing}#b`];
  assert.deepEqual(strictLegacyProblems({ before, after }, { liveSources: [existing] }), []);
});

test("strict legacy counts reject a new request even when action rows merge", () => {
  const existing = legacyRequest({ path: "IMPORTS" });
  const added = legacyRequest({ path: "SHARES", file: "site-transfer.ts" });
  const before = [`${existing}#a`, `${existing}#b`];
  const problems = strictLegacyProblems({ before, after: [existing, added] });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^new legacy transport: PATCH\|[a-f0-9]{12} \(base 1, live 2\)$/);
});

test("strict legacy counts reject growth in a different method or body-key group", () => {
  const path = "IMPORTS";
  const existing = legacyRequest({ path });
  for (const changed of [legacyRequest({ path, method: "POST" }), legacyRequest({ path, body: "name" })]) {
    const problems = strictLegacyProblems({ before: [existing], after: [changed] });
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /^new legacy transport: (PATCH|POST)\|[a-f0-9]{12} \(base 0, live 1\)$/);
  }
});

test("strict legacy counts do not credit a non-legacy row in the base", () => {
  const id = legacyRequest({ path: "IMPORTS" });
  const base = { routes: {}, controls: { [id]: { ...writeControl, transport: "exempt" } } };
  const file = { routes: {}, controls: { [id]: writeControl } };
  const sources = new Map([[id, "request"]] as const);
  const { problems } = checkStrictParity({ ...controlInput, controls: { ...controlInput.controls, sources }, file, base });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^new legacy transport: PATCH\|[a-f0-9]{12} \(base 0, live 1\)$/);
});

test("rejects missing and stale controls", () => {
  const report = classifyParity({ ...controlInput, file: { routes: {}, controls: { "request:gone": writeControl } } });
  assert.deepEqual(report.controlProblems, [
    `missing control: ${CONTROL_ID}`, `missing control: ${PAGE_ID}`, "stale control: request:gone",
  ]);
});

test("rejects a hidden tool or unsupported variant", () => {
  const report = classifyParity({ ...controlInput, file: { routes: {}, controls: {
    [CONTROL_ID]: { ...writeControl, input: { status: "not supported" } },
    [PAGE_ID]: { ...pageControl, surface: "server" },
  } } });
  assert.ok(report.controlProblems.some(problem => problem.includes("unsupported input")));
  assert.ok(report.controlProblems.some(problem => problem.includes("not exposed")));
});

test("requires context and watch classification", () => {
  const report = classifyParity({ ...controlInput, file: { routes: {}, controls: {
    [CONTROL_ID]: { ...writeControl, watch: undefined },
    [PAGE_ID]: { ...pageControl, context: "selection" },
  } } });
  assert.ok(report.controlProblems.some(problem => problem.includes("watch classification")));
  assert.ok(report.controlProblems.some(problem => problem.includes("context coverage")));
});

test("strict parity allows only a same-route intentional conversion with a stable issue ID", () => {
  const routes = ROUTES.slice(0, 1);
  const file = { routes: { [FORM_LIST]: { gap: "Missing controls", issue: "TOVU-PARITY-TEST" } } };
  assert.deepEqual(checkStrictParity({ routes, file, toolIds: TOOL_IDS, base: KNOWN_DEBT }).problems, []);
  const base = { routes: { [FORM_LIST]: { chatless: "ui-only-asset" } } };
  assert.deepEqual(checkStrictParity({ routes, file, toolIds: TOOL_IDS, base }).problems, [`new gap: ${FORM_LIST}`]);
});


test("legacy request IDs survive formatting, body renames, and header edits", () => {
  const file = "example.ts";
  const original = 'authenticatedAdminRequest({ path: "/menu", method: "PATCH", body: payload });';
  const edited = `authenticatedAdminRequest({
    path: "/menu", method: "PATCH", body: menuUpdate, headers: { "X-Client": "admin" },
  });`;
  const [before] = scanAdminRequestSites({ file, source: original });
  const [after] = scanAdminRequestSites({ file, source: edited });
  assert.ok(before && after);
  assert.equal(after.id, before.id);
});

test("request parity keys sorted literal body keys at the same endpoint as write variants", () => {
  const file = "example.ts";
  const scan = (body: string) => scanAdminRequestSites({ file, source:
    `authenticatedAdminRequest({ path: "/menu", method: "PATCH", body: { ${body} } });`,
  });
  const [site] = scan('enabled: true, settings: { title: "Menu" }');
  assert.equal(site?.kind, "request");
  assert.match(site?.id ?? "", /^request:example.ts\|PATCH\|\/menu\|/);
  assert.equal(site?.id, scan('settings: { label: "New menu" }, enabled: false')[0]?.id);
  assert.notEqual(site?.id, scan('visible: true, settings: { title: "Menu" }')[0]?.id);
  assert.equal(scanAdminRequestSites({ file, source: 'createHttpMenuApi({ basePath: "/menus", transport });' })[0]?.kind, "adapter");
});

test("a query string is not part of a request control's endpoint identity", () => {
  const scan = (path: string) => scanAdminRequestSites({ file: "example.ts", source:
    `authenticatedAdminRequest({ method: "DELETE", path: \`${path}\` });`,
  })[0]?.id;
  const endpoint = scan("/workspaces/${WORKSPACE_ID}/assistant/execution-credential");
  assert.match(endpoint ?? "", /^request:example.ts\|DELETE\|\/workspaces\/\$\{WORKSPACE_ID\}\/assistant\/execution-credential\|/);
  assert.equal(scan("/workspaces/${WORKSPACE_ID}/assistant/execution-credential?${providerParams({ providerId })}"), endpoint);
  assert.equal(scan("/workspaces/${WORKSPACE_ID}/assistant/execution-credential?force=1"), endpoint);
  // The path itself still counts, including text computed inside an interpolation.
  assert.notEqual(scan("/workspaces/${WORKSPACE_ID}/assistant/site-credential?force=1"), endpoint);
  assert.notEqual(scan("/workspaces/${WORKSPACE_ID}/assistant/execution-credential${suffix}"), endpoint);
  assert.equal(withoutQueryString({ target: "/menus/${draft ? \"draft\" : id}/items" }), "/menus/${draft ? \"draft\" : id}/items");
  assert.equal(withoutQueryString({ target: "/menus/${draft ? \"draft\" : id}?cascade=${cascade}" }), "/menus/${draft ? \"draft\" : id}");
});

test("request parity reads literal keys from a JSON-stringified body in request init", () => {
  const scan = (body: string) => scanAdminRequestSites({ file: "example.ts", source:
    `request({ path: "/menu" }, { init: { method: "PATCH", body: JSON.stringify(${body}) } });`,
  })[0];
  const original = scan("{ title }");
  assert.ok(original);
  assert.equal(original.id, scan('{ "title": nextTitle }')?.id);
  assert.notEqual(original.id, scan("{ enabled }")?.id);
});

test("the tool call transport cannot import a plugin, MCP or frontend executor", () => {
  for (const file of ["apps/admin/src/lib/admin-http/tool-invoke.ts", "apps/website/src/server/inbound/admin-http/routes/tools/call.ts"]) {
    const source = 'import "./plugin-runtime"; import { bridge } from "./frontend-capabilities"; await import("./mcp");';
    assert.equal(checkToolInvokeImports({ file, source }).length, 3);
  }
  assert.equal(checkToolInvokeImports({ file: "apps/admin/src/App.hooks.ts", source: 'import { invoke } from "./lib/admin-http/tool-invoke";' }).length, 1);
  assert.deepEqual(checkToolInvokeImports({ file: "apps/admin/src/lib/admin-http/tool-invoke.ts", source: 'import type { requestOnce } from "./request";' }), []);
});

test("a request wrapper with a suffix (requestDevSiteSwitch) resolves to the same endpoint id as plain request", () => {
  const file = "example.ts";
  const body = '{ path: `/sites/${name}/activate` }, { init: { method: "POST", body: JSON.stringify({ restartNow: true }) } }';
  const [plain] = scanAdminRequestSites({ file, source: `request<A>(${body});` });
  const [suffixed] = scanAdminRequestSites({ file, source: `requestDevSiteSwitch<A>(${body});` });
  assert.ok(plain && suffixed);
  assert.doesNotMatch(suffixed.id, /unresolved/);
  assert.equal(suffixed.id, plain.id);
});
