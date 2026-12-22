import { sealExternalMcpVaultPayload } from "@jini-ai/mcp/federation/hosted";
import { MAX_PATH_LENGTH } from "@jini-ai/diagnostics/web-evidence";
import { DEFAULT_MAX_BODY_BYTES, MAX_MAX_BODY_BYTES } from "@jini-ai/diagnostics/web-evidence/page-body";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import { externalMcpVaultPorts } from "../../external-mcp/external-mcp-vault.js";
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError } from "@jini-ai/core";
import { createToolRegistry } from "@jini-ai/core";
import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import type { RouteDeps } from "#src/server/routes/types";

import { listToolCatalogEntries } from "#src/assistant/tool-catalog-query";
import { ADMIN_SCREENS } from "../admin-screens.generated.js";
import { siteInspectionAgentToolCatalog } from "#src/features/site-inspection/catalog-host";
import { SameOriginPathError as PublishedPagePathError } from "@jini-ai/diagnostics/web-evidence";
import { SITE_CAPABILITIES_SECTION_NAMES } from "@jini-ai/cms/site-inspection/site-capabilities";
import { SITE_PROFILE_SECTION_NAMES } from "@jini-ai/cms/site-inspection/site-profile";
import { siteInspectionDerivedRisk } from "@jini-ai/cms/site-inspection/tool-registrations";
import { buildSiteInspectionRegistrations, contributeSiteInspectionTools } from "../tool-registrations.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

/**
 * @file The agent-tool half of Site Inspection: that the catalog wires, that `site_get_profile`'s
 * five per-section gates really run for the tool caller too (not only for the HTTP route), that
 * `fetch_published_page` enforces its own permission and its same-origin rule, and that a canary
 * planted in a sealed credential store never appears in `JSON.stringify()` of a tool's OUTPUT.
 *
 * The last one matters on its own, separate from the identical assertion on the HTTP response:
 * `development/scripts/check-openapi-secret-leaks.ts` scans HTTP response bodies and covers no
 * agent-tool output at all, so the tool path needs its own standing evidence rather than inheriting
 * the route's.
 */

const SEALED_CANARY = "CANARY_TOOL_SEALED_e41b7";
const ENV_NAME_CANARY = "CANARY_TOOL_ENV_NAME_93cf";
const PAGE_BODY_CANARY = "CANARY_TOOL_PAGE_BODY_20ad";

function ctxFor(principalId: string, input: unknown): ToolExecutionContext {
  return {
    executionId: "exec-site-inspection",
    principal: { id: principalId } as ToolExecutionContext["principal"],
    run: { id: "run-1" } as ToolExecutionContext["run"],
    input,
    signal: new AbortController().signal,
  };
}

function registrationFor(registrations: ToolRegistration[], id: string): ToolRegistration {
  const found = registrations.find((registration) => registration.descriptor.id === id);
  assert.ok(found, `expected a registration for '${id}'`);
  return found;
}

test("site inspection: the catalog wires in full, with a published schema and a cross-checked risk class", () => {
  const registrations = buildSiteInspectionRegistrations(createRouteDeps());

  assert.deepEqual(
    registrations.map((registration) => registration.descriptor.id).sort(),
    ["fetch_live_url", "fetch_published_page", "site_describe_capabilities", "site_get_profile"],
  );
  assert.equal(registrations.length, siteInspectionAgentToolCatalog.length, "every catalog entry must be wired");

  for (const registration of registrations) {
    assert.ok(registration.descriptor.inputSchema, `${registration.descriptor.id} must publish an input schema`);
    assert.ok(
      (registration.descriptor.description ?? "").length > 200,
      `${registration.descriptor.id}'s description must tell the model when NOT to call it, not just what it does`,
    );
    const schema = registration.descriptor.inputSchema as { type: string; additionalProperties: boolean; required?: string[]; properties: Record<string, unknown> };
    const expected = {
      site_get_profile: { properties: ["pageLimit", "sections"], required: [] },
      site_describe_capabilities: { properties: ["sections"], required: [] },
      fetch_live_url: { properties: ["find", "maxBytes", "origin", "path", "textOnly"], required: ["path"] },
      fetch_published_page: { properties: ["find", "maxBytes", "path", "textOnly"], required: ["path"] },
    }[registration.descriptor.id]!;
    assert.equal(schema.type, "object");
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(Object.keys(schema.properties).sort(), expected.properties);
    assert.deepEqual(schema.required ?? [], expected.required);
    // Jini 0.7.4x states when not to call a tool on its own sectioned line, naming the alternative.
    assert.match(registration.descriptor.description ?? "", /\nDon't use when: [^\n]*\. Use [a-z_]+\.\n/);
    assert.ok(siteInspectionDerivedRisk.has(registration.descriptor.id));
  }
});

test("site inspection: the contributor registers under its own domain key", () => {
  contributions.contributors.clear({});
  contributions.contributors.register({ contribution: contributeSiteInspectionTools() });

  const contributors = contributions.contributors.list({});
  assert.equal(contributors.length, 1);
  assert.equal(contributors[0]?.domain, "site-inspection");
  assert.equal(contributors[0]?.risk, siteInspectionDerivedRisk);

  // Idempotent: a double install replaces rather than duplicating, like every other domain.
  contributions.contributors.register({ contribution: contributeSiteInspectionTools() });
  assert.equal(contributions.contributors.list({}).length, 1);
  contributions.contributors.clear({});
});

test("site_get_profile: the owner gets every section; a principal with no grants gets every section forbidden", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  await deps.settingsReady;
  const registrations = buildSiteInspectionRegistrations(deps);
  const handler = registrationFor(registrations, "site_get_profile").handler;

  const owner = (await handler(ctxFor(await deps.ownerPrincipalId, {}))) as {
    sections: Record<string, { status: string }>;
    completeness: string;
  };
  for (const name of SITE_PROFILE_SECTION_NAMES) {
    assert.equal(owner.sections[name]?.status, "ok", `${name} should be readable by the owner`);
  }
  assert.equal(owner.completeness, "complete");

  // No blanket gate: the call itself succeeds for an ungranted principal and reports the denial
  // per section, which is what lets a caller entitled to 4 of 5 sections still get those 4.
  const stranger = (await handler(ctxFor("principal-with-no-grants", {}))) as {
    sections: Record<string, { status: string }>;
    completeness: string;
  };
  for (const name of SITE_PROFILE_SECTION_NAMES) {
    assert.equal(stranger.sections[name]?.status, "forbidden");
  }
  assert.equal(stranger.completeness, "partial");
});

test("site_get_profile: an unknown section name is refused with the schema attached, not silently dropped", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "site_get_profile").handler;

  await assert.rejects(
    () => handler(ctxFor("anyone", { sections: ["secrets"] })),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /unknown section 'secrets'/);
      // The kit decorates a shape rejection with the published schema so the model can self-correct
      // in one turn rather than guessing the rest of the contract.
      assert.match(err.message, /sections/);
      return true;
    },
  );
});

test("site_get_profile: a canary in a sealed credential store never appears in the tool's serialized output", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  await deps.settingsReady;
  const now = deps.clock.nowIso();

  await deps.externalMcpServerRepo.upsert({
    workspaceId: deps.workspaceId,
    serverId: "canary-mcp",
    version: 1,
    label: "Canary MCP",
    provisionedByPluginId: null,
    transport: "stdio",
    authMode: "static_env",
    enabled: true,
    command: "node",
    url: null,
    args: null,
    allowedToolNames: null,
    writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
    envNames: JSON.stringify([ENV_NAME_CANARY]),
    sealedEnv: await sealExternalMcpVaultPayload({
      deps: { ...externalMcpVaultPorts, keyring: deps.siteAssistantSecretKeyring, sealer: {
        seal: async () => ({ keyId: "k", ciphertext: SEALED_CANARY, nonce: "n", alg: "aes-256-gcm" }),
        open: async () => { throw new Error("site inspection must never decrypt the canary"); },
      } },
      identity: { workspaceId: deps.workspaceId, serverId: "canary-mcp" }, kind: "mcp-env",
      payload: { env: { [ENV_NAME_CANARY]: "canary-value" } },
    }),
    oauthProviderId: null,
    oauthGrant: null,
    oauthClientId: null,
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    aadVersion: 1,
    oauthAadVersion: 0,
    createdAt: now,
    updatedAt: now,
  });
  await deps.postRepo.save({
    workspaceId: deps.workspaceId,
    id: "canary-tool-page",
    title: "Canary Tool Page",
    slug: "canary-tool-page",
    kind: "page",
    status: "published",
    bodyFormat: "json",
    bodyJson: { text: PAGE_BODY_CANARY },
    bodyHtml: null,
    updatedAt: now,
    version: 1,
  } as never);

  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "site_get_profile").handler;
  const output = await handler(ctxFor(await deps.ownerPrincipalId, {}));
  const serialized = JSON.stringify(output);

  for (const canary of [SEALED_CANARY, ENV_NAME_CANARY, PAGE_BODY_CANARY]) {
    assert.ok(!serialized.includes(canary), `'${canary}' leaked into site_get_profile's output`);
  }
  // Not a vacuous sweep: the seeded page really was read, only its body was dropped.
  assert.ok(serialized.includes("canary-tool-page"));
});

test("fetch_published_page: enforces its own permission before doing any work", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  let constructed = 0;
  deps.createSiteApp = () => { constructed += 1; assert.fail("unauthorized app construction"); };
  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "fetch_published_page").handler;

  await assert.rejects(
    () => handler(ctxFor("principal-with-no-grants", { path: "/" })),
    (err: unknown) => err instanceof Error && /not authorized for 'content.read'/.test(err.message),
  );
  assert.equal(constructed, 0);
});

test("fetch_published_page: refuses an off-site path even for a fully granted principal", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "fetch_published_page").handler;
  const owner = await deps.ownerPrincipalId;

  for (const [candidate, message] of [
    ["https://evil.example/x", "path must start with '/' — this tool fetches a route on THIS site and never accepts a full URL or a remote host. Got 'https://evil.example/x'."],
    ["//evil.example/x", "path must not start with '//' — a protocol-relative path resolves to a different host, which this tool never fetches."],
    ["/a/../../etc/passwd", "path must not contain a '..' segment (encoded or not): '/a/../../etc/passwd'."],
    ["/api/admin/v1/x", "path must not target '/api' — that is the authenticated admin/API surface, not a published page."],
  ]) {
    await assert.rejects(
      () => handler(ctxFor(owner, { path: candidate })),
      (err: unknown) => {
        assert.ok(err instanceof ToolInputError);
        const schema = registrationFor(buildSiteInspectionRegistrations(deps), "fetch_published_page").descriptor.inputSchema;
        // Every reason already ends its sentence; Jini 0.7.5 no longer appends a second period.
        assert.equal(err.message, `${message} Fix the input and retry — this will not resolve on retry without an input change. Schema for 'fetch_published_page': ${JSON.stringify(schema)}`);
        return true;
      },
      `should refuse '${candidate}'`,
    );
  }
});

test("fetch_published_page: renders a real route of this site through the real composition root", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  await deps.settingsReady;
  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "fetch_published_page").handler;

  const result = (await handler(ctxFor(await deps.ownerPrincipalId, { path: "/", maxBytes: 20_000 }))) as {
    path: string;
    status: number;
    headers: Record<string, string>;
    cookies: unknown[];
    body: string;
    bodyBytes: number;
    truncated: boolean;
  };

  assert.equal(result.path, "/");
  assert.equal(typeof result.status, "number");
  assert.ok(result.status >= 200 && result.status < 500, `unexpected status ${result.status}`);
  assert.equal(result.status, 200);
  assert.match(result.body, /<!doctype html>/i);
  // 8801888ef intentionally caps raw HTML at 20 KB. A fresh site carries no consent bootstrap: the
  // banner is off by default (owner, 2026-11-02), so the cap falls on the page itself.
  assert.equal(result.bodyBytes, 20_000);
  assert.equal(result.truncated, true);
  assert.ok(!result.body.includes('id="jini-consent-config"'));
  const text = await handler(ctxFor(await deps.ownerPrincipalId, { path: "/", textOnly: true, maxBytes: 20_000 })) as typeof result;
  assert.equal(text.status, 200);
  assert.equal(text.truncated, false);
  assert.ok(text.body.includes("This is your home page."));
  assert.ok(typeof result.body === "string");
  assert.ok(Array.isArray(result.cookies));
  assert.equal(result.headers["set-cookie"], undefined, "raw set-cookie must never survive into the result");
  const limited = await handler(ctxFor(await deps.ownerPrincipalId, { path: "/", maxBytes: 64 })) as typeof result;
  assert.equal(limited.status, 200);
  assert.equal(limited.bodyBytes, 64);
  assert.equal(limited.truncated, true);
  assert.equal(limited.body, Buffer.from(result.body).subarray(0, 64).toString("utf8"));
});

/** The collector preserves its path error; the handler decorates shape rejections as ToolInputError. */
test("fetch_published_page: preserves the collector path error and surfaces the decorated handler contract", async () => {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  await assert.rejects(
    async () => {
      const { fetchPublishedPage } = await import("@jini-ai/diagnostics/web-evidence/published-page");
      const { RESERVED_SEGMENTS } = await import("@jini-ai/cms/routing/site/reserved-paths");
      const { trackFetch } = await import("@jini-ai/diagnostics/observability");
      await fetchPublishedPage({ deps: Object.assign(Object.create(deps), { reservedSegments: RESERVED_SEGMENTS, trackFetch }), input: { path: "//evil.example" } });
    },
    PublishedPagePathError,
  );
  const handler = registrationFor(buildSiteInspectionRegistrations(deps), "fetch_published_page").handler;
  const awaitOwner = await deps.ownerPrincipalId;
  await assert.rejects(() => handler(ctxFor(awaitOwner, { path: "//evil.example" })), (error: unknown) => {
    assert.ok(error instanceof ToolInputError);
    assert.equal(error instanceof PublishedPagePathError, false, "shape errors are decorated as ToolInputError");
    assert.match(error.message, /^path must not start with '\/\/' — a protocol-relative path resolves to a different host, which this tool never fetches\. Fix the input and retry/);
    return true;
  });
});

/** This domain's registrations over a real composition root, wired to a real registry the way both
 *  composition roots wire it: `listCatalogTools` reads the same registry the registrations go into. */
async function capabilitiesHandlerOverRealRegistry() {
  const deps: RouteDeps = createRouteDeps();
  await deps.identityReady;
  await deps.settingsReady;
  const registry = createToolRegistry({});
  const registrations = buildSiteInspectionRegistrations(
    Object.assign(deps, { listCatalogTools: () => listToolCatalogEntries(registry) }),
  );
  for (const registration of registrations) registry.register(registration);
  return { deps, registry, handler: registrationFor(registrations, "site_describe_capabilities").handler };
}

test("site_describe_capabilities: the owner gets all three sections, with tools read from the live registry", async () => {
  const { deps, registry, handler } = await capabilitiesHandlerOverRealRegistry();

  const owner = (await handler(ctxFor(await deps.ownerPrincipalId, {}))) as {
    completeness: string;
    sections: Record<string, { status: string; data?: unknown }> & {
      tools: { status: string; data: { total: number; domains: { domain: string; tools: { id: string }[] }[] } };
      adminScreens: { status: string; data: { screens: unknown[] } };
    };
  };

  for (const name of SITE_CAPABILITIES_SECTION_NAMES) {
    assert.equal(owner.sections[name]?.status, "ok", `${name} should be readable by the owner`);
  }
  assert.equal(owner.completeness, "complete");
  assert.equal(owner.sections.tools.data.total, registry.list({}).length);
  const siteDomain = owner.sections.tools.data.domains.find((domain) => domain.domain === "site");
  assert.ok(siteDomain?.tools.some((tool) => tool.id === "site_describe_capabilities"));
  assert.deepEqual(owner.sections.adminScreens.data.screens, ADMIN_SCREENS);
});

test("site_describe_capabilities: no blanket gate — a principal with no grants gets every section forbidden", async () => {
  const { handler } = await capabilitiesHandlerOverRealRegistry();

  const stranger = (await handler(ctxFor("principal-with-no-grants", {}))) as {
    completeness: string;
    sections: Record<string, { status: string }>;
  };

  for (const name of SITE_CAPABILITIES_SECTION_NAMES) {
    assert.equal(stranger.sections[name]?.status, "forbidden");
  }
  assert.equal(stranger.completeness, "partial");
});

test("site_describe_capabilities: an unknown section name is refused with the valid names, not silently dropped", async () => {
  const { handler } = await capabilitiesHandlerOverRealRegistry();

  // `pages` is a real site_get_profile section — the refusal proves each tool validates against its
  // OWN vocabulary.
  await assert.rejects(
    () => handler(ctxFor("anyone", { sections: ["pages"] })),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /unknown section 'pages'/);
      assert.match(err.message, /tools, adminScreens, contentTypes/);
      return true;
    },
  );
});

test("site_describe_capabilities: side-effect free and published read-only", () => {
  const registration = registrationFor(buildSiteInspectionRegistrations(createRouteDeps()), "site_describe_capabilities");

  assert.equal(siteInspectionDerivedRisk.get("site_describe_capabilities"), "none");
  assert.equal(registration.descriptor.readOnly, true);
});

test("site_describe_capabilities: the description says the tools list is not filtered by the caller's permissions", () => {
  // `listCatalogTools` reads the composition root's whole registry with no principal in scope, the
  // same catalog `search_tools` ranks. A description promising tools "registered for you" tells a
  // model every listed tool is one it may run.
  const entry = siteInspectionAgentToolCatalog.find((tool) => tool.name === "site_describe_capabilities");
  assert.ok(entry);

  assert.doesNotMatch(entry.description, /registered for you/);
  assert.match(entry.description, /not filtered by your permissions/);
});


test("bound catalog retains all four registered names and exact site path/body limits", () => {
  assert.deepEqual(siteInspectionAgentToolCatalog.map(tool => tool.name), ["site_get_profile", "site_describe_capabilities", "fetch_live_url", "fetch_published_page"]);
  const definition = siteInspectionAgentToolCatalog.find(tool => tool.name === "fetch_published_page");
  assert.ok(definition);
  const schema = definition.inputSchema as { properties: { path: { maxLength: number }; maxBytes: { description: string; maximum: number } } };
  assert.equal(schema.properties.path.maxLength, MAX_PATH_LENGTH);
  assert.ok(schema.properties.maxBytes.description.includes(`Default ${DEFAULT_MAX_BODY_BYTES};`));
  assert.equal(schema.properties.maxBytes.maximum, MAX_MAX_BODY_BYTES);
});
