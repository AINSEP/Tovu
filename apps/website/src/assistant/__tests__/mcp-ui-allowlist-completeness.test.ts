import { POLICY_CONFIRMATION_TOOL_IDS } from "../../contracts/headless/index.js";
/**
 * @file Structural guard for `MCP_UI_REDEEMABLE_TOOL_IDS` (2026-09-24 unwired-sink sweep).
 *
 * A tool that opens a `SurfaceExchangeStore` exchange parks until the human's click arrives at
 * `POST /api/admin/v1/mcp-ui/tool-calls`, and that endpoint refuses every tool id not on the
 * allowlist. Five tools shipped with a working dialog whose every click 403'd, the latest at the time
 * being `publish_content_publish` (43b80a2ed) — since deleted along with the tool itself
 * (`ADS-memory/.local-artifacts/publish-criteria-tool-webmcp-plan-2026-09-24.md` §4 S4) — because the
 * allowlist is maintained by hand in a different file from the tool. The per-id tests in
 * `mcp-ui-tool-calls.test.ts` only cover ids someone remembered to add. This test scans the source
 * for every `surfaceExchanges.open(...)` call instead, resolves its `toolId` constant, and requires
 * the id on the allowlist — and, conversely, requires every allowlisted id to be either an exchange
 * opener or a named carve-out.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";
import type { SurfaceEmission } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";

import { MCP_UI_REDEEMABLE_TOOL_IDS } from "../mcp-ui-tool-calls.js";
import { RENDER_UI_TOOL_ID, buildRenderUiRegistrations } from "../render-ui-tool.js";

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Exchanges whose answer arrives on the A2UI action route (`a2ui-actions-route.ts`), not the
 *  MCP-UI tool-calls endpoint, so they need no allowlist entry. */
const A2UI_EXCHANGE_TOOL_IDS = new Set(["assistant_render_ui", "assistant_demo_a2ui"]);

// Visitor confirmations use a dedicated store and reply channel, keeping visitor replies separate
// from admin MCP-UI callbacks. Jini owns their open call; mcp-ui-tool-calls-route.visitor-isolation.test.ts
// guards the host's store construction and reply isolation instead of adding an admin allowlist entry.

/** Permanent-delete handlers iterate a static catalog and pass a parameterised toolId to
 * requireHumanConfirm. Their real exchange/handler tests exercise every id, including bypasses. */
const PARAMETERISED_EXCHANGE_TOOL_IDS = new Set<string>([
  ...POLICY_CONFIRMATION_TOOL_IDS,
  // the host binds this id; Jini opens the exchange
  "credential_copy_from_project",
  // the host binds this id; Jini opens the exchange
  "deployment_ops_set_secret",
  "agent_plugin_connect", // the host binds this id; Jini opens the exchange
  // The host injects defineSecretCardTool; Jini's registrations (@jini-ai/mcp/external,
  // @jini-ai/user-management/identity) open the exchange under their own tool-id constants.
  "external_mcp_save", "identity_user_create",
  // The host binds this synthetic ID through tool-recovery-preset.ts; Jini opens the exchange.
  "assistant_tool_failure_recovery",
  // Settings shares a confirmWrite adapter for the set/clear handlers; the behavioral tests
  // exercise both IDs with the real exchange store, including wrong-binding and typed answers.
  "assistant_ask_choice", "settings_set_value", "settings_clear_value",
  "trash_empty", "trash_purge_item", "media_purge_asset", "comments_purge_comment",
  "identity_user_delete", "external_mcp_delete", "custom_credential_delete",
  "deployment_delete_provider_credential", "source_control_delete_credential",
  // Newsletter's shared confirmation helper receives the ID from the tested caller.
  "newsletter_send_campaign", "newsletter_schedule_campaign", "newsletter_resume_campaign",
]);

/** Allowlisted without opening an exchange — see `mcp-ui-tool-calls.ts` for each justification. */
const NON_EXCHANGE_CARVE_OUTS = new Set(["content_post_search"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

interface ExchangeScan {
  /** Resolved tool ids, one per `surfaceExchanges.open(...)` call with a named constant. */
  readonly toolIds: ReadonlySet<string>;
  /** `file: CONSTANT` for every call whose `toolId` could not be resolved to a string literal. */
  readonly unresolved: readonly string[];
  /** Unresolved ids that are named imports from a `@jini-ai/*` module, keyed by local name. */
  readonly packageImports: ReadonlyMap<string, { readonly module: string; readonly name: string }>;
}

// These exact dynamic expressions are adapters for handlers tested through real exchanges.
// New unresolved expressions fail closed, including in these same files.
const DYNAMIC_BINDINGS = new Map<string, ReadonlySet<string>>([
  ["contracts/core/human-confirm.ts", new Set(["toolId", "description"])],
  ["assistant/external-mcp-call-confirmation.ts", new Set(["actionConfirmSpec(spec, context.approvalRequest)"])],
  ["assistant/tool-approval-policy.ts", new Set(["toolId", "description"])],
  // All five replacement tools are exercised against real exchanges by theme-file-safety.test.ts.
  ["features/theme/file-mutation-tools.ts", new Set(["description"])],
  ["assistant/ask-choice-tool.ts", new Set(["toolId"])],
  ["features/settings/tool-registrations.ts", new Set(["toolId"])],
  // The copy tool receives the host-bound credential_copy_from_project id; Jini owns the exchange.
  ["features/custom-credentials/credential-copy-tool.ts", new Set(["toolId"])],
  // Host operations supply the fixed credential approval description to the shared confirmation owner.
  ["features/custom-credentials/tool-registrations.ts", new Set(["description"])],
  ["features/identity/tool-registrations.ts", new Set(["registration.descriptor.id"])],
  ["features/permanent-delete/tool-registrations.ts", new Set(["toolId", "spec.name"])],
  ["features/database-transfer/tool-registrations.ts", new Set(["binding", "describeTransferApproval({ plan })"])],
]);

// These open APIs operate on plugin sources, sealed credentials or filesystem watches, never surface exchanges.
// Match the complete reviewed call and file: a different argument or receiver still fails closed.
const NON_EXCHANGE_OPEN_CALLS = new Map<string, ReadonlySet<string>>([
  // The import-local CLI opens a bounded archive FILE with fs.promises.open; nothing to do with an exchange.
  ["cli/commands/import-local.ts", new Set([`fsp.open(file, "r")`])],
  ["features/plugin-runtime/source-tools.ts", new Set(["port.open({ id: pluginId }, {})"])],
  ["features/vendor-credentials/vault-adapter.ts", new Set(["required.sealer.open(input, options)"])],
  ["server/runtime/composition/site-key-recovery.ts", new Set(["input.previous.open(required, options)"])],
  ["platform/secrets/vault-kinds.ts", new Set(["required.sealer.open(input, options)"])],
  // p11 T4: maintenance marker and recovery copies fsync plain files/directories through injected fs handles.
  ["features/storage/compaction-marker.ts", new Set([`files.open(temp, "r")`, `files.open(opsDir, "r")`])],
  ["features/storage/compaction-recovery-ports.ts", new Set([`fs.open(file, "r")`])],
  // The settings change feed opens Jini's SSE route session; it streams revisions, never a surface exchange.
  ["server/runtime/composition/modules/settings.ts", new Set(["settingsEventsRoute.open(feed)"])],
  // 7f97eb6f0: owner MFA unseals its stored authenticator secret; no card or exchange is involved.
  ["server/inbound/admin-http/owner-mfa-deps.ts", new Set(["secrets().open(input)"])],
  // f82b172d6 (A04) / ab8ccf9f3: the credential stores open their injected CredentialVaultBinding,
  // which returns a SecretsVaultService over sealed vault rows; no card or exchange is involved.
  ["features/deployments/publish-credentials/store.ts", new Set([
    "bound(deps).open({ ...deps, storageError: () => new PublishCredentialSecretStoreUnconfiguredError(CREDENTIAL_MESSAGES.storage) })",
  ])],
  ["features/source-control/store.ts", new Set([
    "bound(deps).open({ ...deps, storageError: () => new SourceControlCredentialSecretStoreUnconfiguredError(CREDENTIAL_MESSAGES.storage) })",
  ])],
  // 2b0e2d7d9: member OIDC login unseals its redirect state and emailed-code continuation.
  ["features/member-login/oidc-login.ts", new Set([
    "stateless.open({ state: input.params.state, ownerKey, providerId: config.provider.id, redirectUri: config.redirectUri })",
    "continuationCodec({ deps, input, version: config.version }).open({ state: input.continuation })", // object-args form of the same reviewed call
  ])],
]);

function scanExchangeTexts(
  texts: readonly { file: string; text: string }[],
  { importedConstants = new Map() }: { importedConstants?: ReadonlyMap<string, string> } = {},
): ExchangeScan {
  const sources = texts.map(({ file, text }) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  const constants = new Map<string, ts.Expression>();
  const packageImports = new Map<string, { module: string; name: string }>();
  const walk = (node: ts.Node, visit: (node: ts.Node) => void) => {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  };
  for (const source of sources) walk(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      constants.set(node.name.text, node.initializer);
    }
    // Moved tool-id constants are imported from Jini; only a value import can name a runtime id.
    const declaration = ts.isImportSpecifier(node) && !node.isTypeOnly ? node.parent.parent.parent : undefined;
    if (declaration && ts.isImportDeclaration(declaration) && !declaration.importClause!.isTypeOnly
      && ts.isStringLiteral(declaration.moduleSpecifier) && declaration.moduleSpecifier.text.startsWith("@jini-ai/")) {
      const specifier = node as ts.ImportSpecifier;
      packageImports.set(specifier.name.text, { module: declaration.moduleSpecifier.text, name: (specifier.propertyName ?? specifier.name).text });
    }
  });
  const unparen = (node: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ? unparen(node.expression) : node;
  const resolve = (node: ts.Expression, seen = new Set<string>()): string | undefined => {
    node = unparen(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
      const value = constants.get(node.text);
      if (value) return resolve(value, new Set([...seen, node.text]));
      return importedConstants.get(node.text);
    }
    return undefined;
  };
  const property = (node: ts.Expression | undefined, name: string): ts.Expression | undefined => {
    if (!node || !ts.isObjectLiteralExpression(unparen(node))) return undefined;
    for (const prop of (unparen(node) as ts.ObjectLiteralExpression).properties) {
      if (prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) && prop.name.text === name) {
        if (ts.isPropertyAssignment(prop)) return prop.initializer;
        if (ts.isShorthandPropertyAssignment(prop)) return prop.name;
      }
    }
    return undefined;
  };
  // toolApprovalConfirmation copies descriptor.id into the prepared spec's toolId. Follow only
  // that known builder and an identity dialog; other prepared values must still fail closed.
  const preparedConfirmationId = (prepare: ts.Expression | undefined): ts.Expression | undefined => {
    if (!prepare || !ts.isArrowFunction(prepare) || ts.isBlock(prepare.body)) return undefined;
    const call = unparen(prepare.body);
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== "toolApprovalConfirmation") return undefined;
    return property(property(call.arguments[0], "descriptor"), "id");
  };
  const preparedDialogSpec = (node: ts.PropertyAssignment, dialog: ts.ArrowFunction, body: ts.Expression): ts.Expression => {
    if (dialog.parameters.length !== 1) return body;
    const parameter = dialog.parameters[0]!.name;
    if (!ts.isIdentifier(parameter)) return body;
    if (!ts.isIdentifier(body) || body.text !== parameter.text) return body;
    const owner = node.parent;
    // TypeScript's PropertyAssignment.parent is always an ObjectLiteralExpression.
    if (!ts.isCallExpression(owner.parent)) return body;
    const callee = owner.parent.expression;
    if (!ts.isIdentifier(callee) || callee.text !== "humanConfirmedToolHandler") return body;
    return preparedConfirmationId(property(owner, "prepare")) ?? body;
  };
  const toolIds = new Set<string>();
  const unresolved: string[] = [];
  const unresolvedImports = new Map<string, { module: string; name: string }>();
  for (const source of sources) {
    const relative = path.relative(SRC_ROOT, source.fileName);
    const record = (spec: ts.Expression | undefined, node: ts.Node) => {
      const value = property(spec, "toolId") ?? spec;
      const id = value && resolve(value);
      if (id) toolIds.add(id);
      else if (!value || !DYNAMIC_BINDINGS.get(relative)?.has(value.getText(source))) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const imported = value && ts.isIdentifier(unparen(value)) ? packageImports.get((unparen(value) as ts.Identifier).text) : undefined;
        if (imported) unresolvedImports.set((unparen(value!) as ts.Identifier).text, imported);
        unresolved.push(`${relative}:${line}: ${value?.getText(source) ?? "missing argument"}`);
      } else {
        // The host adapters delegate these registered IDs to Jini rather than declaring a literal binding.
        if (relative === "assistant/ask-choice-tool.ts") toolIds.add("assistant_ask_choice");
        if (relative === "features/database-transfer/tool-registrations.ts") {
          toolIds.add("database_transfer_set_destination");
          toolIds.add("database_transfer_run");
        }
      }
    };
    walk(source, (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === "open") {
          // Typed sealer delegations and source-folder openers have no exchange binding.
          const isNonExchangeOpen = NON_EXCHANGE_OPEN_CALLS.get(relative)?.has(node.getText(source)) === true;
          if (!isNonExchangeOpen && !property(node.arguments[0], "sealed")) record(property(node.arguments[0], "binding") ?? node.arguments[0], node);
        } else if (ts.isIdentifier(callee) && callee.text === "requireHumanConfirm") {
          record(property(node.arguments[0], "spec") ?? node.arguments[2], node);
        } else if (ts.isIdentifier(callee) && callee.text === "defineSecretCardTool") {
          // Jini opens the exchange for this spec; enumerate its binding rather than exempting it.
          record(node.arguments[0], node);
        }
      }
      // approvalToolHandler moved the host dialog facts to `describe`; Jini opens the exchange.
      // Inspect its inline object contract just like the existing plan handler's `dialog` contract.
      const isApprovalDescription = ts.isPropertyAssignment(node) && node.name.getText(source) === "describe"
        && ts.isCallExpression(node.parent.parent)
        && ts.isIdentifier(node.parent.parent.expression) && node.parent.parent.expression.text === "approvalToolHandler"
        && ts.isArrowFunction(node.initializer) && !ts.isBlock(node.initializer.body)
        && ts.isObjectLiteralExpression(unparen(node.initializer.body));
      if (ts.isPropertyAssignment(node) && (node.name.getText(source) === "dialog" || isApprovalDescription) && ts.isArrowFunction(node.initializer)) {
        const body = node.initializer.body;
        if (ts.isBlock(body)) {
          const returned = body.statements.find(ts.isReturnStatement);
          record(returned?.expression, node);
        } else record(preparedDialogSpec(node, node.initializer, body), node);
      }
    });
  }
  return { toolIds, unresolved, packageImports: unresolvedImports };
}

/**
 * Tool-id constants moved into Jini packages are read from the real export, never a copied literal,
 * so a renamed engine id still has to be on the allowlist. A non-string export stays unresolved.
 */
async function scanExchangeOpeners(files: readonly string[]): Promise<ExchangeScan> {
  const texts = files.map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const first = scanExchangeTexts(texts);
  const importedConstants = new Map<string, string>();
  for (const [local, { module, name }] of first.packageImports) {
    const value = (await import(module) as Record<string, unknown>)[name];
    if (typeof value === "string") importedConstants.set(local, value);
  }
  return importedConstants.size === 0 ? first : scanExchangeTexts(texts, { importedConstants });
}

test("a tool id imported from a Jini package resolves only through its real exported value", () => {
  const text = `
    import { MOVED_ID } from "@jini-ai/example/tools";
    import type { TYPE_ID } from "@jini-ai/example/tools";
    store.open({ binding: { principalId: "p", toolId: MOVED_ID }, emit });
    store.open({ binding: { principalId: "p", toolId: TYPE_ID }, emit });`;
  const file = path.join(SRC_ROOT, "fixture.ts");
  const unloaded = scanExchangeTexts([{ file, text }]);
  assert.deepEqual([...unloaded.packageImports], [["MOVED_ID", { module: "@jini-ai/example/tools", name: "MOVED_ID" }]]);
  assert.equal(unloaded.unresolved.length, 2);
  const loaded = scanExchangeTexts([{ file, text }], { importedConstants: new Map([["MOVED_ID", "moved_tool"]]) });
  assert.deepEqual([...loaded.toolIds], ["moved_tool"]);
  assert.deepEqual(loaded.unresolved, [`fixture.ts:5: TYPE_ID`]);
});

test("the source inventory includes nested implementation files and excludes declarations, tests and dependencies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "mcp-ui-inventory-"));
  try {
    for (const dir of ["nested", "__tests__", "node_modules"]) mkdirSync(path.join(root, dir));
    for (const file of ["entry.ts", "nested/tool.ts", "entry.test.ts", "types.d.ts", "notes.md", "__tests__/fixture.ts", "node_modules/vendor.ts"]) {
      writeFileSync(path.join(root, file), "");
    }
    assert.deepEqual(sourceFiles(root).map(file => path.relative(root, file)).sort(), ["entry.ts", path.join("nested", "tool.ts")].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the opener scan loads real aliased Jini strings and keeps non-string exports unresolved", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "mcp-ui-imports-"));
  const file = path.join(root, "fixture.ts");
  try {
    writeFileSync(file, 'store.open({ binding: { toolId: "local_tool" } });');
    assert.deepEqual([...(await scanExchangeOpeners([file])).toolIds], ["local_tool"]);
    writeFileSync(file, [
      'import { FEDERATED_ENTITY_TYPE as ID, FEDERATED_CONNECTION_DEFAULTS as NOT_ID } from "@jini-ai/mcp/federation";',
      'store.open({ binding: { toolId: ID } });',
      'store.open({ binding: { toolId: NOT_ID } });',
    ].join("\n"));
    const result = await scanExchangeOpeners([file]);
    assert.deepEqual([...result.toolIds], ["federated-mcp-connection"]);
    assert.deepEqual(result.unresolved, [`${path.relative(SRC_ROOT, file)}:3: NOT_ID`]);
    assert.deepEqual([...result.packageImports], [["NOT_ID", { module: "@jini-ai/mcp/federation", name: "FEDERATED_CONNECTION_DEFAULTS" }]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the parser resolves wrapped aliases and fails closed for cycles, methods, computed keys and missing arguments", () => {
  const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, "fixture.ts"), text: [
    'import { type TYPE_ID, FOREIGN_ID } from "other-package";',
    'const BASE = `wrapped_tool`; const ALIAS = ((BASE as string) satisfies string);',
    'const LEFT = RIGHT; const RIGHT = LEFT;',
    'store.open({ binding: { toolId: ALIAS } });',
    'store.open({ binding: { toolId: LEFT } });',
    'store.open({ binding: { toolId() { return "method"; } } });',
    'store.open({ binding: { ["toolId"]: "computed" } });',
    'store.open();',
    'requireHumanConfirm();',
    'defineSecretCardTool();',
  ].join("\n") }]);
  assert.deepEqual([...fixture.toolIds], ["wrapped_tool"]);
  assert.deepEqual([...fixture.packageImports], []);
  assert.deepEqual(fixture.unresolved, [
    'fixture.ts:5: LEFT',
    'fixture.ts:6: { toolId() { return "method"; } }',
    'fixture.ts:7: { ["toolId"]: "computed" }',
    'fixture.ts:8: missing argument', 'fixture.ts:9: missing argument', 'fixture.ts:10: missing argument',
  ]);
});

test("only the reviewed confirmation builder can resolve an identity dialog", () => {
  const fixtures = [
    'humanConfirmedToolHandler({ dialog: spec => spec });',
    'humanConfirmedToolHandler({ prepare: function () {}, dialog: spec => spec });',
    'humanConfirmedToolHandler({ prepare: () => { return "hidden"; }, dialog: spec => spec });',
    'humanConfirmedToolHandler({ prepare: () => "hidden", dialog: spec => spec });',
    'humanConfirmedToolHandler({ prepare: () => helpers.toolApprovalConfirmation({ descriptor: { id: "hidden" } }), dialog: spec => spec });',
    'humanConfirmedToolHandler({ prepare: () => toolApprovalConfirmation(), dialog: spec => spec });',
    'helpers.humanConfirmedToolHandler({ prepare: () => toolApprovalConfirmation({ descriptor: { id: "wrong_receiver" } }), dialog: spec => spec });',
    'const handlers = { prepare: () => toolApprovalConfirmation({ descriptor: { id: "not_called" } }), dialog: spec => spec };',
    'humanConfirmedToolHandler({ dialog: () => unknownSpec });',
    'humanConfirmedToolHandler({ prepare: () => toolApprovalConfirmation({ descriptor: { id: "two_parameters" } }), dialog: (spec, ctx) => spec });',
    'humanConfirmedToolHandler({ dialog: ({ spec }) => spec });',
    'humanConfirmedToolHandler({ dialog: spec => ({ toolId: "direct_tool" }) });',
  ];
  const result = scanExchangeTexts([{ file: path.join(SRC_ROOT, "fixture.ts"), text: fixtures.join("\n") }]);
  assert.deepEqual([...result.toolIds], ["direct_tool"]);
  assert.deepEqual(result.unresolved, [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(line => `fixture.ts:${line}: spec`),
    'fixture.ts:9: unknownSpec', 'fixture.ts:10: spec', 'fixture.ts:11: spec',
  ]);
});

test("block dialogs inspect their return and report absent returns instead of silently disappearing", () => {
  const result = scanExchangeTexts([{ file: path.join(SRC_ROOT, "fixture.ts"), text: [
    'handler({ dialog: () => { const local = "unused"; return { toolId: "block_tool" }; } });',
    'handler({ dialog: () => { const local = "unused"; } });',
    'handler({ dialog: () => { return; } });',
    'otherHandler({ describe: () => ({ toolId: "unrelated_description" }) });',
  ].join("\n") }]);
  assert.deepEqual([...result.toolIds], ["block_tool"]);
  assert.deepEqual(result.unresolved, ['fixture.ts:2: missing argument', 'fixture.ts:3: missing argument']);
});

// F5.6: the scanner must see alternate receivers, literals, shorthand and reordered fields.
test("the parser enumerates alternate opener shapes and reports unresolved bindings", () => {
  const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, "fixture.ts"), text: `
    const TOOL = "literal_tool";
    const toolId = "shorthand_tool";
    store.open({ binding: { principalId: "p", toolId: TOOL }, emit });
    anotherStore.open({ emit, binding: { principalId: "p", toolId: "inline_tool" } });
    store.open({ binding: { toolId, principalId: "p" }, emit });
    defineSecretCardTool({ toolId: "secret_tool", prepare, form, save });
    approvalToolHandler({ describe: () => ({ toolId: "approval_tool" }), prepare, run });
    approvalToolHandler({ describe: () => ({ toolId: unknownApprovalId }), prepare, run });
    store.open({ binding, emit });
    store.open({ binding: { principalId: "p", toolId: unknownId }, emit });
  ` }]);
  assert.deepEqual([...fixture.toolIds].sort(), ["approval_tool", "inline_tool", "literal_tool", "secret_tool", "shorthand_tool"]);
  assert.equal(fixture.unresolved.length, 3);
  assert.match(fixture.unresolved[0]!, /unknownApprovalId$/);
  assert.match(fixture.unresolved[1]!, /binding$/);
  assert.match(fixture.unresolved[2]!, /unknownId$/);
});

test("the parser follows identity dialogs to prepared confirmation IDs and fails closed for unknown flows", () => {
  const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, "fixture.ts"), text: `
    humanConfirmedToolHandler(surfaces, {
      prepare: async () => toolApprovalConfirmation({ descriptor: { id: "prepared_tool" } }),
      dialog: spec => spec,
    });
    humanConfirmedToolHandler(surfaces, {
      prepare: async () => toolApprovalConfirmation({ descriptor: { id: unknownPreparedId } }),
      dialog: spec => spec,
    });
    humanConfirmedToolHandler(surfaces, {
      prepare: async () => unrelatedBuilder({ descriptor: { id: "not_a_confirmation" } }),
      dialog: spec => spec,
    });
    humanConfirmedToolHandler(surfaces, {
      prepare: async () => toolApprovalConfirmation({ descriptor: { id: "not_the_dialog" } }),
      dialog: spec => otherSpec,
    });
  ` }]);
  assert.deepEqual([...fixture.toolIds], ["prepared_tool"]);
  assert.equal(fixture.unresolved.length, 3);
  assert.match(fixture.unresolved[0]!, /unknownPreparedId$/);
  assert.match(fixture.unresolved[1]!, /spec$/);
  assert.match(fixture.unresolved[2]!, /otherSpec$/);
});

test("the federated card adapter permits only its reviewed dynamic spec expression", () => {
  const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, "assistant/external-mcp-call-confirmation.ts"), text: `
    requireHumanConfirm({ ctx, surfaces, spec: actionConfirmSpec(spec, context.approvalRequest) });
    requireHumanConfirm({ ctx, surfaces, spec: actionConfirmSpec(otherSpec, context.approvalRequest) });
  ` }]);
  assert.deepEqual(fixture.unresolved, [
    "assistant/external-mcp-call-confirmation.ts:3: actionConfirmSpec(otherSpec, context.approvalRequest)",
  ]);
});

test("a reviewed sealer exemption leaves other unresolved open calls visible", () => {
  const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, "features/vendor-credentials/vault-adapter.ts"), text: `
    required.sealer.open(input, options);
    required.sealer.open(otherInput, options);
    store.open({ binding, emit });
  ` }, { file: path.join(SRC_ROOT, "fixture.ts"), text: `
    this.sealer.open(input, optional);
  ` }]);
  assert.deepEqual(fixture.unresolved, [
    "features/vendor-credentials/vault-adapter.ts:3: otherInput",
    "features/vendor-credentials/vault-adapter.ts:4: binding",
    "fixture.ts:2: input",
  ]);
});

test("reviewed non-exchange open calls do not hide new surface bindings in the same file", () => {
  for (const [file, calls] of NON_EXCHANGE_OPEN_CALLS) for (const call of calls) {
    const fixture = scanExchangeTexts([{ file: path.join(SRC_ROOT, file), text: `${call};\nstore.open({ binding: { toolId: unknownId } });` }]);
    assert.deepEqual(fixture.toolIds.size, 0);
    assert.deepEqual(fixture.unresolved, [`${file}:${call.split("\n").length + 1}: unknownId`]);
  }
});

function missingFromAllowlist(openers: ReadonlySet<string>, allowlist: ReadonlySet<string>): string[] {
  return [...new Set([...openers, ...PARAMETERISED_EXCHANGE_TOOL_IDS])]
    .filter((id) => !A2UI_EXCHANGE_TOOL_IDS.has(id) && !allowlist.has(id))
    .sort();
}

const scan = await scanExchangeOpeners(sourceFiles(SRC_ROOT));

test("every surfaceExchanges.open(...) call names a toolId constant this scan can resolve", () => {
  assert.deepEqual(scan.unresolved, []);
});

test("the scan finds the known exchange openers (guards against a scan that silently matches nothing)", () => {
  for (const id of [
    // Keep the sentinel on a live host opener while credential_save replaces the save tools.
    "webhooks_delete_subscription",
    "assistant_ask_choice",
    "credential_save",
    // These now open inside Jini, so the source scan cannot see them: external_mcp_save and
    // identity_user_create (see PARAMETERISED_EXCHANGE_TOOL_IDS); deployment_execute_static_publish,
    // database_execute_migrate_forward, backup_execute_restore and publish_content_execute_pull
    // (POLICY_CONFIRMATION_TOOL_IDS). The imported-constant path publish_content_execute_pull used to
    // exercise stays pinned by "a tool id imported from a Jini package resolves only through ...".
    "database_transfer_set_destination",
    // assistant_render_ui is NOT a Tovu-source opener any more: 5b8586fa2 moved its exchange open into
    // Jini (`renderA2uiSurface`, @jini-ai/agentic/render-surface). The test below pins that opener.
    // Through `humanConfirmedToolHandler`'s `dialog:` spec, not a direct call.
    "taxonomy_execute_merge_term",
    // Routine writers open their own card inside the handler (P3-T4.T), through the injected requireHumanConfirm.
    "routine_create", "routine_set_enabled", "routine_delete",
  ]) {
    assert.ok(scan.toolIds.has(id), `expected the scan to find '${id}'`);
  }
});

test("assistant_render_ui's exchange opener, moved into Jini (5b8586fa2), binds its own id on the A2UI channel", async t => {
  // The source scan cannot see an opener that lives in a package, so drive the real registration and
  // record the binding it opens. The A2UI channel is what justifies A2UI_EXCHANGE_TOOL_IDS' carve-out.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "a2ui" });
  const open = t.mock.method(surfaceExchanges, "open");
  const emitted: SurfaceEmission[] = [];
  const registration = buildRenderUiRegistrations({ _routeDeps: undefined, surfaces: { surfaceExchanges } }, { rejectionGraceMs: 1 })
    .find(candidate => candidate.descriptor.id === RENDER_UI_TOOL_ID);
  assert.ok(registration, "the render-ui tool must be wired");
  const result = await registration.handler({ executionId: "e", principal: { id: "p" }, run: { id: "r" }, signal: new AbortController().signal,
    input: { components: [{ id: "root", component: "Text", text: "hi" }] } }, { emitSurface: async surface => { emitted.push(surface); } });
  assert.deepEqual(open.mock.calls.map(call => call.arguments[0].binding), [{ toolId: "assistant_render_ui", principalId: "p", channel: "a2ui" }]);
  assert.deepEqual(emitted.map(surface => surface.channel), ["a2ui", "a2ui"]);
  assert.deepEqual(result, { rendered: true, note: "The surface is now visible to the administrator: on this screen's canvas or in the chat, as the Current admin screen " +
    "block's 'Where drawings appear' line says (in the chat when there is no such line). Briefly describe what it shows and say where it is." });
  assert.equal(surfaceExchanges.size(), 0, "the completed render releases its exchange");
  assert.ok(A2UI_EXCHANGE_TOOL_IDS.has(RENDER_UI_TOOL_ID));
});

test("every tool that opens an MCP-UI exchange is on MCP_UI_REDEEMABLE_TOOL_IDS", () => {
  assert.deepEqual(missingFromAllowlist(scan.toolIds, MCP_UI_REDEEMABLE_TOOL_IDS), []);
});

test("the completeness check reports a tool whose allowlist entry is missing", () => {
  const withoutDelete = new Set([...MCP_UI_REDEEMABLE_TOOL_IDS].filter((id) => id !== "webhooks_delete_subscription"));
  assert.deepEqual(missingFromAllowlist(scan.toolIds, withoutDelete), ["webhooks_delete_subscription"]);
});

test("every allowlisted id opens an exchange or is a named carve-out", () => {
  const unexplained = [...MCP_UI_REDEEMABLE_TOOL_IDS]
    .filter((id) => !scan.toolIds.has(id) && !PARAMETERISED_EXCHANGE_TOOL_IDS.has(id) && !NON_EXCHANGE_CARVE_OUTS.has(id))
    .sort();
  assert.deepEqual(unexplained, []);
});

// P3-T4.T: the three routine writers open a card inside the handler and are redeemable; the read-only list opens nothing.
test("routine create, set-enabled and delete are card-opening and redeemable; routine_list is neither and is not on the callback allowlist", () => {
  for (const id of ["routine_create", "routine_set_enabled", "routine_delete"]) {
    assert.ok(scan.toolIds.has(id), `${id} opens a human-confirm card`);
    assert.ok(MCP_UI_REDEEMABLE_TOOL_IDS.has(id), `${id} is redeemable`);
  }
  assert.equal(scan.toolIds.has("routine_list"), false);
  assert.equal(MCP_UI_REDEEMABLE_TOOL_IDS.has("routine_list"), false);
});
