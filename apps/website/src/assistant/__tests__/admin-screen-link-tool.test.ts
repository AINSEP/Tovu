import assert from "node:assert/strict";
import test from "node:test";

import type { ToolRegistration } from "@jini-ai/core";
import { ToolInputError } from "@jini-ai/core";

import { ADMIN_SCREEN_LINK_TOOL_ID, buildAdminScreenLinkRegistrations, buildAdminScreenPath } from "../admin-screen-link-tool.js";

/**
 * @file `assistant_admin_screen_link`'s own round trip — the general fallback for "take the human to
 * the right admin screen" once no in-chat tool can perform the action itself (see that file's own
 * header for the observed failure this closes: a credential-creation request that dead-ended with
 * prose directions instead of something the human could open).
 *
 * Three things this suite exists to prove, matching the survey that shaped the tool's design:
 *  - the relative path this tool builds is exactly what `apps/admin/src/lib/router.ts`'s
 *    `adminHref`/`DEFAULT_ADMIN_BASE` would also produce for the same route (`/admin/<segment>`,
 *    `?tab=` for a tabbed screen) — asserted here as a literal string, not re-derived, since this
 *    tool has no import path to that module (see the implementation file's own header for why).
 *  - an absolute `url` is included ONLY when `TOVU_PUBLIC_URL` is configured, and is absent
 *    otherwise — this tool must never fabricate a local origin (the same INV-07 rule
 *    `Jini/packages/cms/src/seo/sitemap.ts`'s `buildRobots` also follows, though `buildRobots` gets there via a
 *    verified `OriginRegistryPort` lookup this tool structurally has no access to — see the
 *    implementation file's own header for why).
 *  - malformed input (missing/blank path, a path that reduces to nothing once its leading slashes
 *    are stripped) is refused with a clear message rather than silently producing a broken link.
 */

function buildHandler(): ToolRegistration["handler"] {
  const registrations: ToolRegistration[] = buildAdminScreenLinkRegistrations({});
  const registration = registrations.find((r) => r.descriptor.id === ADMIN_SCREEN_LINK_TOOL_ID);
  assert.ok(registration, "the tool must be wired");
  return registration.handler;
}

function call(handler: ToolRegistration["handler"], input: unknown) {
  return handler({
    executionId: "exec-1",
    principal: { id: "principal-1" },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  } as Parameters<typeof handler>[0]);
}

test("buildAdminScreenPath joins a bare segment under /admin with no query", () => {
  assert.equal(buildAdminScreenPath({ path: "access-tokens" }), "/admin/access-tokens");
});

test("buildAdminScreenPath strips a leading slash the caller supplied", () => {
  assert.equal(buildAdminScreenPath({ path: "/media" }), "/admin/media");
});

test("buildAdminScreenPath appends ?tab= for a tabbed screen, URL-encoded", () => {
  // matchRoute parses URLSearchParams, whose query serialization encodes spaces as '+'.
  assert.equal(
    buildAdminScreenPath({ path: "settings", tab: "external mcp" }),
    "/admin/settings?tab=external+mcp",
  );
});

test("buildAdminScreenPath rejects a path that is nothing but slashes", () => {
  assert.throws(() => buildAdminScreenPath({ path: "///" }), /path/i);
});

// 500-redact defect (RED->GREEN): this used to reject with a bare `Error`, which
// `@jini-ai/daemon`'s `ToolExecutor` tags `errorKind: 'internal'` — the classification
// `@jini-ai/http-kit`'s `delegatedToolExecuteRoute` SEC-005-redacts into a message-stripped 500.
// It now throws `ToolInputError`, mirroring `features/post/tool-registrations.ts`'s fix shape.
test("buildAdminScreenPath's rejection is a ToolInputError (400), not a bare Error (redacted 500)", () => {
  assert.throws(() => buildAdminScreenPath({ path: "///" }), (err: unknown) => err instanceof ToolInputError);
});

test("the tool handler returns the relative path and no url when TOVU_PUBLIC_URL is unset", async () => {
  const previous = process.env.TOVU_PUBLIC_URL;
  delete process.env.TOVU_PUBLIC_URL;
  try {
    const handler = buildHandler();
    const result = await call(handler, { path: "access-tokens" });
    assert.deepEqual(result, { path: "/admin/access-tokens" });
  } finally {
    if (previous === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = previous;
  }
});

test("the tool handler includes an absolute url when TOVU_PUBLIC_URL is configured", async () => {
  const previous = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = "https://example.tovu.test";
  try {
    const handler = buildHandler();
    const result = await call(handler, { path: "access-tokens", tab: undefined });
    assert.deepEqual(result, {
      path: "/admin/access-tokens",
      url: "https://example.tovu.test/admin/access-tokens",
    });
  } finally {
    if (previous === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = previous;
  }
});

test("the tool handler refuses a call with no path", async () => {
  const handler = buildHandler();
  await assert.rejects(() => call(handler, {}), /path/i);
});

test("the tool handler refuses a non-object input", async () => {
  const handler = buildHandler();
  await assert.rejects(() => call(handler, "access-tokens"), /object/i);
});

// F6.2/F4.4: each unsafe path is the only invalid input; reject before building a link.
for (const path of ['../api', 'media?x=1', 'media#top', 'https://evil.example', '%2e%2e/api']) {
  test(`buildAdminScreenPath rejects an unsafe screen path: ${path}`, () => {
    assert.throws(() => buildAdminScreenPath({ path }), (error: unknown) =>
      error instanceof ToolInputError && /path/.test(error.message));
  });
}

test('the tool normalizes a public origin with a trailing slash', async (t) => {
  const previous = process.env.TOVU_PUBLIC_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = previous;
  });
  process.env.TOVU_PUBLIC_URL = 'https://example.tovu.test/';
  assert.deepEqual(await call(buildHandler(), { path: 'media' }), {
    path: '/admin/media', url: 'https://example.tovu.test/admin/media',
  });
});

// The env port: every TOVU_PUBLIC_URL shape is supplied as a plain record, never via process.env.
function buildHandlerWithEnv(env: Readonly<Record<string, string | undefined>>): ToolRegistration["handler"] {
  const registration = buildAdminScreenLinkRegistrations({ adminScreenLinkEnv: env })
    .find((r) => r.descriptor.id === ADMIN_SCREEN_LINK_TOOL_ID);
  assert.ok(registration, "the tool must be wired");
  return registration.handler;
}

for (const [label, value] of [
  ["absent", undefined],
  ["blank", "   "],
  ["not a URL", "not a url"],
  ["a non-http(s) scheme", "ftp://files.example.test"],
] as const) {
  test(`an injected TOVU_PUBLIC_URL that is ${label} degrades to the relative path with no url`, async () => {
    const result = await call(buildHandlerWithEnv({ TOVU_PUBLIC_URL: value }), { path: "settings", tab: "general" });
    assert.deepEqual(result, { path: "/admin/settings?tab=general" });
  });
}

test("an injected http (not only https) origin is accepted and joined with the path", async () => {
  const result = await call(buildHandlerWithEnv({ TOVU_PUBLIC_URL: " http://local.tovu.test:8080/base " }), { path: "media" });
  assert.deepEqual(result, { path: "/admin/media", url: "http://local.tovu.test:8080/admin/media" });
});


test("the no-tab fallback resolves the actual Agent Plugins route and validates the tab", () => {
  assert.equal(buildAdminScreenPath({ path: "agent-plugins", tab: "installed" }), "/admin/addons/agent-plugins?tab=installed");
  assert.equal(buildAdminScreenPath({ path: "addons/agent-plugins", tab: "add" }), "/admin/addons/agent-plugins?tab=add");
  // The Downloaded tab is gone from Agent Plugins (the site Plugins screen keeps its own), so no link may point at it.
  for (const input of [{ path: "made-up" }, { path: "posts", tab: "drafts" }, { path: "agent-plugins", tab: "ui-ux-design" }, { path: "agent-plugins", tab: "downloaded" }]) {
    assert.throws(() => buildAdminScreenPath(input), ToolInputError);
  }
});

test("a whitespace-only tab is omitted, while padding around a real tab is trimmed", () => {
  assert.equal(buildAdminScreenPath({ path: "settings", tab: " \t " }), "/admin/settings");
  assert.equal(buildAdminScreenPath({ path: "settings", tab: "  external mcp  " }), "/admin/settings?tab=external+mcp");
});

test("the assistant can find an admin panel by its tab name without knowing the route", async () => {
  const handler = buildHandlerWithEnv({});
  const result = await call(handler, { query: "external MCP settings panel" }) as {
    screens: Array<{ id: string; label: string; path: string; description: string }>;
  };

  assert.ok(result.screens.length <= 5, "the search returns a shortlist");
  assert.equal(result.screens[0]?.id, "providers");
  assert.equal(result.screens[0]?.path, "/admin/addons/integrations?tab=external-mcp");
  assert.match(result.screens[0]?.description ?? "", /External MCP/);
  assert.deepEqual(await call(handler, { query: "unmatchablequartzterm" }), { screens: [] });
  await assert.rejects(() => call(handler, { query: "external MCP", path: "settings" }), ToolInputError);
});

test("finds a setting by its field name and opens the tab that contains the field", async () => {
  for (const [query, path] of [
    ["custom accent color", "/admin/admin-ui?tab=appearance"],
    ["sender From address", "/admin/email?tab=sender"],
  ]) {
    const result = await call(buildHandlerWithEnv({}), { query }) as { screens: { path: string }[] };
    assert.equal(result.screens[0]?.path, path, query);
  }
});
