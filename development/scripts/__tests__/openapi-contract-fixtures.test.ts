import "../../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { buildContractProbeRequest, seedContractProbeForm, type ContractProbeType } from "../lib/openapi-contract-fixtures.js";
import { loadOpenApiOperations, type OpenApiOperation } from "../lib/openapi-operations.js";
import { loginBarePrincipal, loginOwner, startTovuServer } from "../lib/tovu-test-server.js";

type ProbeCase = readonly [string, string, Exclude<ContractProbeType, "RESOURCE_EMPTY_200" | "IDEMPOTENCY_409">, number];

// Each formerly failing request must reach its intended condition on the real composed server.
// Literal expected statuses are independent of the fixture builder (including the valid empty 200).
const CASES: readonly ProbeCase[] = [
  ["002-content-entry-authoring.yaml", "create_post", "VALIDATION_400", 400],
  ["002-content-entry-authoring.yaml", "create_page", "VALIDATION_400", 400],
  ["005-plugin-system.yaml", "set_plugin_enabled", "PERM_403", 403],
  ["005-plugin-system.yaml", "set_plugin_enabled", "RESOURCE_404", 404],
  ["006-identity-and-authorization.yaml", "write_policy_permission", "RESOURCE_404", 404],
  ["007-settings-core-ledger.yaml", "set_setting_value", "PERM_403", 403],
  ["007-settings-core-ledger.yaml", "clear_setting_value", "PERM_403", 403],
  ["007-settings-core-ledger.yaml", "reset_settings_namespace", "PERM_403", 403],
  ["009-redirects.yaml", "create_redirect", "PERM_403", 403],
  ["009-redirects.yaml", "import_redirects", "PERM_403", 403],
  ["010-forms.yaml", "create_form_definition", "PERM_403", 403],
  ["010-forms.yaml", "update_form_definition", "PERM_403", 403],
  ["010-forms.yaml", "submit_form", "VALIDATION_400", 400],
  ["011-newsletter.yaml", "create_newsletter_campaign", "PERM_403", 403],
  ["011-newsletter.yaml", "send_test_newsletter_campaign", "PERM_403", 403],
  ["011-newsletter.yaml", "send_test_newsletter_campaign", "RESOURCE_404", 404],
  ["011-newsletter.yaml", "create_newsletter_list", "PERM_403", 403],
  ["011-newsletter.yaml", "list_newsletter_subscriptions", "RESOURCE_404", 200],
  ["011-newsletter.yaml", "create_newsletter_subscription", "PERM_403", 403],
  ["011-newsletter.yaml", "create_newsletter_subscription", "RESOURCE_404", 404],
  ["011-newsletter.yaml", "import_newsletter_subscriptions", "PERM_403", 403],
  ["011-newsletter.yaml", "import_newsletter_subscriptions", "RESOURCE_404", 404],
  ["012-menus.yaml", "update_menu_tree", "PERM_403", 403],
  ["012-menus.yaml", "update_menu_tree", "RESOURCE_404", 404],
  ["012-menus.yaml", "assign_menu_location", "PERM_403", 403],
  ["012-menus.yaml", "assign_menu_location", "RESOURCE_404", 404],
  ["021-media-assets.yaml", "upload_media", "PERM_403", 403],
  ["021-media-assets.yaml", "replace_media_providers", "VALIDATION_400", 400],
  ["021-media-assets.yaml", "get_media_rendition", "RESOURCE_404", 404],
];

test("OpenAPI contract: all 29 original mismatches reach the documented condition with real HTTP inputs", async (t) => {
  const server = await startTovuServer();
  t.after(() => server.close());
  const ownerCookie = await loginOwner(server.baseUrl);
  const bareCookie = await loginBarePrincipal(server.routeDeps, server.baseUrl);
  const formSlug = await seedContractProbeForm({ request: fetch, baseUrl: server.baseUrl, ownerCookie, workspaceId: "workspace-local" });
  const operations = loadOpenApiOperations(path.resolve(import.meta.dirname, "..", "..", "..", "openapi"));
  // The provider set's current revision: the whole-set PUT needs it in If-Match to reach validation.
  const providers = await fetch(`${server.baseUrl}/api/admin/v1/workspaces/workspace-local/media/providers`, { headers: { cookie: ownerCookie } });
  assert.equal(providers.status, 200);
  const providersEtag = providers.headers.get("etag");
  assert.ok(providersEtag, "GET media/providers returns its revision as an ETag");

  for (const [file, operationId, probeType, expectedStatus] of CASES) {
    const operation = operations.find((op) => op.file === file && op.operationId === operationId);
    assert.ok(operation, `${file}#${operationId} is documented`);
    assert.ok(operation.statusCodes.includes(String(expectedStatus)), `${operationId} documents ${expectedStatus}`);
    const cookie = probeType === "PERM_403" ? bareCookie : ownerCookie;
    const input = buildContractProbeRequest({
      operation, probeType, workspaceId: "workspace-local", headers: operation.requiresAuth ? { cookie } : {},
    }, { formSlug, ...(operationId === "replace_media_providers" ? { ifMatch: providersEtag } : {}) });
    assert.equal(input.expectedStatus, String(expectedStatus), `${operationId}: ${probeType}`);
    const response = await fetch(`${server.baseUrl}${input.url}`, {
      method: operation.method.toUpperCase(), headers: input.headers, body: input.body,
    });
    const bodyText = await response.text();
    assert.equal(response.status, expectedStatus, `${operationId}: ${probeType}: ${bodyText}`);
    // The list routes are cursor-paged now (Jini newsletter specs): an empty page carries nextCursor: null.
    if (expectedStatus === 200) assert.deepEqual(JSON.parse(bodyText), { data: [], nextCursor: null });
    if (probeType === "PERM_403") assert.equal(JSON.parse(bodyText).code, "FORBIDDEN");
  }
});

test("OpenAPI contract form setup refuses failed or inactive fixtures", async () => {
  for (const response of [
    new Response("{}", { status: 400 }),
    new Response(JSON.stringify({ data: { slug: "probe", status: "disabled" } }), { status: 201 }),
    new Response(JSON.stringify({ data: { slug: "wrong", status: "active" } }), { status: 201 }),
  ]) {
    await assert.rejects(seedContractProbeForm({
      request: async () => response, baseUrl: "http://unused.invalid", ownerCookie: "owner", workspaceId: "workspace-local",
    }, { slug: "probe" }), /contract form setup/);
  }
});

const probeOperation: OpenApiOperation = {
  file: 'fixture.yaml', method: 'post', operationId: 'unknown_operation',
  urlTemplate: '/api/workspaces/{workspaceId}/items/{itemId}', pathParams: ['workspaceId', 'itemId'],
  tags: [], statusCodes: ['200', '400', '401', '403', '404'], requiresAuth: true,
  requestBodyRequired: false, successResponse: undefined,
};

test('bodyless probes preserve caller headers and isolate a missing workspace', () => {
  const headers = { cookie: 'owner=fixture' };
  const request = buildContractProbeRequest({ operation: probeOperation, probeType: 'WORKSPACE_404', workspaceId: 'real/workspace', headers });
  assert.deepEqual(request, {
    probeType: 'WORKSPACE_404', expectedStatus: '404', url: '/api/workspaces/does-not-exist-workspace/items/placeholder', headers, body: undefined,
  });
  assert.equal(request.headers, headers, 'a bodyless probe needs no header copy');
  assert.deepEqual(headers, { cookie: 'owner=fixture' });
});

test('required permission probes send the valid body and explicit revision without changing caller headers', () => {
  const headers = { cookie: 'bare=fixture', 'if-match': 'old-basis' };
  const request = buildContractProbeRequest({
    operation: { ...probeOperation, operationId: 'set_plugin_enabled', requestBodyRequired: true },
    probeType: 'PERM_403', workspaceId: 'real/workspace', headers,
  }, { ifMatch: 'live-basis' });
  assert.deepEqual(request, {
    probeType: 'PERM_403', expectedStatus: '403', url: '/api/workspaces/real%2Fworkspace/items/placeholder',
    headers: { cookie: 'bare=fixture', 'if-match': 'live-basis', 'content-type': 'application/json' }, body: '{"enabled":false}',
  });
  assert.deepEqual(headers, { cookie: 'bare=fixture', 'if-match': 'old-basis' });
});

test('unknown operations get an empty validation object even when their body is optional', () => {
  assert.deepEqual(buildContractProbeRequest({ operation: probeOperation, probeType: 'VALIDATION_400', workspaceId: 'local', headers: {} }), {
    probeType: 'VALIDATION_400', expectedStatus: '400', url: '/api/workspaces/local/items/placeholder',
    headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(buildContractProbeRequest({ operation: { ...probeOperation, requestBodyRequired: true }, probeType: 'AUTH_401', workspaceId: 'local', headers: {} }).body, '{}');
});

test('form validation requires a seeded slug and encodes it into the request', () => {
  const operation = { ...probeOperation, operationId: 'submit_form', urlTemplate: '/forms/{slug}', pathParams: ['slug'] };
  const input = { operation, probeType: 'VALIDATION_400' as const, workspaceId: 'local', headers: {} };
  for (const formSlug of [undefined, '']) {
    assert.throws(() => buildContractProbeRequest(input, { formSlug }), { name: 'Error', message: 'submit_form validation requires a seeded active form' });
  }
  assert.deepEqual(buildContractProbeRequest(input, { formSlug: 'active/form' }), {
    probeType: 'VALIDATION_400', expectedStatus: '400', url: '/forms/active%2Fform', headers: { 'content-type': 'application/json' }, body: '{}',
  });
});

test('form seeding sends the exact setup request and returns its default active slug', async () => {
  const calls: unknown[] = [];
  const request: typeof fetch = async (url, init) => {
    calls.push([url, init]);
    return Response.json({ data: { slug: 'openapi-contract-validation-form', status: 'active' } }, { status: 201 });
  };
  assert.equal(await seedContractProbeForm({ request, baseUrl: 'http://fixture.invalid', ownerCookie: 'owner=fixture', workspaceId: 'space/one' }), 'openapi-contract-validation-form');
  assert.deepEqual(calls, [['http://fixture.invalid/api/admin/v1/workspaces/space%2Fone/forms', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: 'owner=fixture' },
    body: '{"name":"Contract validation form","slug":"openapi-contract-validation-form","fields":[{"id":"name","label":"Name","type":"text","required":true}]}',
  }]]);
});

test('form seeding refuses missing data, slug, or active status despite a created response', async () => {
  for (const payload of [{}, { data: {} }, { data: { status: 'active' } }, { data: { slug: 'probe' } }]) {
    await assert.rejects(seedContractProbeForm({
      request: async () => Response.json(payload, { status: 201 }), baseUrl: 'http://fixture.invalid', ownerCookie: 'owner=fixture', workspaceId: 'local',
    }, { slug: 'probe' }), { name: 'Error', message: 'contract form setup did not return the requested active form' });
  }
});
