import assert from "node:assert/strict";
import { mock, test } from "node:test";

// Factories below record their input ports. The assembly and its deferred getters stay real;
// the sibling integration suite covers the services those factories normally construct.
const inputs = new Map<string, Record<string, unknown>>();
const resolved: unknown[] = [];
const commerceCloses: unknown[][] = [];

function recorder({ name, result = {} }: { name: string; result?: unknown }, _optional = {}) {
  return (required: Record<string, unknown>) => {
    assert.equal(inputs.has(name), false, `${name} must be composed once per assembly`);
    inputs.set(name, required);
    return result;
  };
}

const siblings: Record<string, string[]> = {
  "route-deps-content-chat": ["routeDepsContentTrash", "routeDepsChatAgents"],
  "route-deps-assistant-mcp": ["routeDepsAssistantSettings", "routeDepsExternalMcpOAuth", "routeDepsExecutionPlugins"],
  "route-deps-site-providers": ["routeDepsSiteThemesTelemetry", "routeDepsProviderAnalytics"],
  "route-deps-members-mail": ["routeDepsMembersMail", "routeDepsMailFormsNewsletter"],
  "route-deps-comments-plugins": ["routeDepsTaxonomyComments", "routeDepsPluginsSiteApp"],
  "route-deps-publish-credentials": ["routeDepsPublishCredentials"],
};
for (const [file, names] of Object.entries(siblings)) {
  mock.module(new URL(`../${file}.js`, import.meta.url).href, {
    namedExports: Object.fromEntries(names.map(name => [name, recorder({ name })])),
  });
}
mock.module(new URL("../pre-assembly.js", import.meta.url).href, { namedExports: {
  composePreAssembly: recorder({ name: "preAssembly", result: {
    siteAppBootWork: new Set<Promise<void>>(), resolveRouteDeps: (deps: unknown) => { resolved.push(deps); },
  } }),
} });
mock.module(new URL("../after-assembly-forms-search.js", import.meta.url).href, { namedExports: {
  wireFormsAndSearch: recorder({ name: "formsSearch", result: { widgetAdoptionReady: Promise.resolve() } }),
} });
mock.module(new URL("../../credentials-host-ports.js", import.meta.url).href, { namedExports: {
  bindCredentialsHostPorts: recorder({ name: "credentials" }),
} });
mock.module(new URL("../../static-site-context.js", import.meta.url).href, { namedExports: {
  bindStaticSiteContext: recorder({ name: "staticContext", result: async () => ({ name: "Bakery" }) }),
} });
mock.module(new URL("../shared-oauth-commerce.js", import.meta.url).href, { namedExports: {
  compositionCommerce: recorder({ name: "commerce", result: {
    commerce: { kind: "commerce" }, commerceCatalog: { kind: "catalog" },
    close: (...args: unknown[]) => { commerceCloses.push(args); },
  } }),
} });
mock.module(new URL("../../plugin-host.js", import.meta.url).href, { namedExports: {
  createTovuPluginHost: recorder({ name: "pluginHost", result: { kind: "plugin-host" } }),
} });
mock.module(new URL("../site-update-binding.js", import.meta.url).href, { namedExports: {
  bindSiteUpdateRuntime: recorder({ name: "updateRuntime" }), createHttpJsonGetter: recorder({ name: "jsonGetter" }),
} });
mock.module("#src/features/site-update/operation-update-lock", { namedExports: {
  createOperationUpdateLock: recorder({ name: "updateLock" }),
} });
mock.module("@jini-ai/cms/pages/html-reverter", { namedExports: {
  registerPageHtmlReverter: recorder({ name: "htmlReverter" }),
} });
mock.module("#src/features/site-backup/static-site-packager", { namedExports: { createStaticSitePackager: () => ({}) } });
mock.module("#src/features/site-export/index", { namedExports: { exportSite: recorder({ name: "export" }) } });
mock.module(new URL("../site-sharing.js", import.meta.url).href, { namedExports: { configureSiteSharing: () => undefined } });
mock.module(new URL("../site-imports.js", import.meta.url).href, { namedExports: { configureSiteImports: () => undefined } });
mock.module("#src/server/runtime/composition/site-portability", { namedExports: { composeSiteSavedKeys: () => ({}) } });
mock.module("#src/features/deployments/static-publish/credentials", { namedExports: { composePublishCredentialSource: () => ({}) } });
mock.module(new URL("../../site-consent.js", import.meta.url).href, { namedExports: { bindSiteConsentService: () => ({}) } });
mock.module(new URL("../../site-cookie-consent.js", import.meta.url).href, { namedExports: {
  createSiteCookieConsentDeps: recorder({ name: "cookieConsent" }), bindCookieConsentAnalyticsGate: () => undefined,
} });
const { assembleRouteDepsPhase } = await import("../assembly-phases.js");

type Required = Parameters<typeof assembleRouteDepsPhase>[0];

function assemble(_required: Record<string, never>, _optional = {}) {
  inputs.clear();
  resolved.length = 0;
  commerceCloses.length = 0;
  const closers: Array<() => unknown> = [];
  const result = assembleRouteDepsPhase({
    dbPath: "/site/content.db", workspaceId: "site-7", overrides: {}, trashAdapters: new Map(),
    resolvedSiteBinding: { dir: "/site/bakery", name: "Bakery" },
    agentPluginLifecycle: { loadPluginContributions: async () => ({ items: [], refusals: [] }) },
    mediaProviders: { registry: {} }, resolvedMailer: { operations: {} }, outboundTestOrigins: [],
    clock: { nowMs: () => 7 },
    onStoreClose: ({ registration }: { registration: () => unknown }) => { closers.push(registration); },
  } as unknown as Required);
  return { result, closers };
}

test("every deferred assembly consumer receives the completed route deps bag", () => {
  const { result } = assemble({});
  const consumers: ReadonlyArray<readonly [string, string]> = [
    ["preAssembly", "routeDeps"], ["routeDepsAssistantSettings", "routeDeps"],
    ["routeDepsExternalMcpOAuth", "routeDeps"], ["routeDepsPluginsSiteApp", "routeDeps"],
    ["routeDepsPublishCredentials", "routeDeps"], ["credentials", "readDeps"], ["staticContext", "readDeps"],
  ];
  for (const [consumer, port] of consumers) {
    const input = inputs.get(consumer);
    assert.ok(input, `${consumer} was composed`);
    const read = input[port] as () => unknown;
    assert.equal(read(), result.routeDeps, `${consumer} receives this site's own completed deps`);
  }
  assert.deepEqual(resolved, [result.routeDeps]);
  assert.equal(inputs.get("staticContext")!.siteName, "Bakery");
  assert.equal(inputs.get("formsSearch")!.routeDeps, result.routeDeps);
  assert.equal(inputs.get("pluginHost")!.deps, result.routeDeps);
  assert.deepEqual(result.routeDeps.pluginHost, { kind: "plugin-host" });
});

test("the store closer closes the commerce binding created for this site", async () => {
  const { result, closers } = assemble({});
  assert.deepEqual(result.routeDeps.commerce, { kind: "commerce" });
  assert.deepEqual(result.routeDeps.commerceCatalog, { kind: "catalog" });
  assert.equal(inputs.get("commerce")!.workspaceId, "site-7");
  assert.deepEqual(commerceCloses, []);
  assert.equal(closers.length, 1);
  await closers[0]!();
  assert.deepEqual(commerceCloses, [[]]);
});
