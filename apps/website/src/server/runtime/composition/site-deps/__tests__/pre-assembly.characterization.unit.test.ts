import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

// Pins what this slice must not change: its call sits where the moved statements sat, the moved
// statements keep their order, and inputs that are built later are only read lazily.
const DEPS = new URL("../assembly-phases.ts", import.meta.url);
const SLICE = new URL("../pre-assembly.ts", import.meta.url);
const parse = (url: URL): ts.SourceFile => ts.createSourceFile(url.pathname, fs.readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true);
const firstLine = (node: ts.Node): string => node.getText().split("\n")[0].trim();
function bodyOf(file: ts.SourceFile, name: string): readonly ts.Statement[] {
  const found = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found?.body, `${name} not found`);
  return found.body.statements;
}

test("B24: the call keeps the moved statements' place in assembleRouteDepsPhase", () => {
  const body = bodyOf(parse(DEPS), "assembleRouteDepsPhase");
  const at = body.findIndex((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.initializer && ts.isCallExpression(d.initializer) && d.initializer.expression.getText() === "composePreAssembly"));
  assert.ok(at > 0, "slice call missing");
  assert.equal(firstLine(body[at - 1]), "const { mediaAccessEvidence, dbPath, overrides, onStoreClose, formCollectionProviders, agentPluginLayout, agentPluginLifecycle, assistantAgentInventory, federatedMcpPresetRegistry, resolvedSiteBinding, resolvedThemesDir, skillLayout, kernel, blobStore, isMediaRemote, mediaIsRemoteByEnv, resolvedUploadsDir, workspaceId, publishTrustRevocations, chat, mediaProviders, clock, idGen, pluginActivationRepo, postSearchBackfillReady, reportToolAuditError, pluginRuntime, adminPasswordResetReady, analyticsSettingsReady, assistantSettingsReady, commentsSettingsReady, executionSettingsReady, identity, presentationRepo, seoReady, settingsPrincipals, settingsReady, settingsRepo, settingsUiTabsReady, siteDisplayName, siteSettingsReady, siteTimeZone, siteTitlePreservationStore, siteTitleReady, siteTitleSettingsDeps, blobHydrationReady, commentsReady, mediaTransformReady, menuBindingsReady, menuRepo, navLocationBindingRepo, newsletterListRepo, newsletterReady, transformDefinitionRepo, assetRenditionRepo, bus, originRegistry, outbox, redirectHitSink, redirectRepo, formDeliveryRepo, trashRegistry, trashRepo, trashAdapters, isInTrash, removePlugin, removeUser, trash, trashTransaction, redirectsWriteDeps, databaseIntrospection, databaseLedgerRepo, dbOps, migrationRunsRepo, publishContentRunRepo, restorePointsRepo, entryRefsRepo, entryRepo, formDefinitionRepo, sqliteEntryTermRepo, stampWatermark, taxonomyRepo, taxonomyRevisionRepo, termRepo, widgetBindingRepo, commentsCapability, commentsModule, contentTypeIndexProvisioner, contentTypeRepo, formSubmissionRepo, memberRepo, newsletterHooks, newsletterKeyring, newsletterSubscriberDirectory, runtimeMode, siteAssistantSecretKeyring, siteAssistantSecretSealer, externalMcpOAuthDevices, externalMcpServerRepo, siteAssistantCredentialRepo, siteReferenceRepo, projectSiteId, projectStore, projectVault, customCredentialSetRepo, providerConfigSource, providerPlugins, projectKeys, aiTraceSink, observability, tracker, customCredentialsHttpClient, mailDurableOutboxReady, mediaImportHttpClient, outboundTestOrigins, publishContentPeerHttpClient, resolvedMailer, siteBackupHttpClient, assetBlobRepo, mediaRepo, postRepo, changeSets, mediaContentTypeStore, publishContentBaselineRepo, publishContentBundleRepo, publishContentFileBlobIndex, publishContentPeerRepo, publishContentSeedHash, removeTheme, siteThemes, publishContentApplyPort, agentPluginConnections, derivedPublicOrigin, externalMcpOAuthHttpPorts, guardedOutboundHttpClient, consoleLogger } = required;");
  assert.equal(firstLine(body[at + 1]), "trashAdapters.set(SKILL_TRASH_TYPE, createSkillTrashAdapter({ skillLayout, siteBinding: resolvedSiteBinding }));");
  assert.equal(firstLine(body[at + 2]), "const routeDeps: NewsletterRouteDeps & AdminCommandSurfaceDeps = {");
});

test("B24: the moved statements keep their order", () => {
  const declared = bodyOf(parse(SLICE), "composePreAssembly").flatMap((s) => ts.isVariableStatement(s) ? s.declarationList.declarations.filter((d) => d.initializer?.getText() !== "required").map((d) => d.name.getText().replace(/\s+/g, " ")) : []);
  assert.deepEqual(declared, ["adminSurfaceHandlersReady","siteAppBootWork","seoDeps","sitemapService","resolveRouteDeps","routeDepsBuilt","siteConsentReady","bundledSourceRoot","pluginExports","agentPluginMcp"]);
});

test("B24: later-built inputs are only read lazily", () => {
  const getters: readonly string[] = ["routeDeps"];
  const eager: string[] = [];
  const visit = (node: ts.Node, nested: boolean): void => {
    const parent = node.parent;
    if (ts.isIdentifier(node) && getters.includes(node.text) && !nested && !(ts.isPropertyAccessExpression(parent) && parent.name === node) && !ts.isBindingElement(parent) && !ts.isPropertyAssignment(parent)) eager.push(node.text);
    ts.forEachChild(node, (child) => visit(child, nested || ts.isFunctionLike(child)));
  };
  for (const statement of bodyOf(parse(SLICE), "composePreAssembly")) visit(statement, false);
  assert.deepEqual(eager, []);
});
