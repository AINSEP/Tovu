import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry, createToolRegistry, batchDescriptorFor, withBatchInput } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { type AgentToolDefinition } from "@jini-ai/core";
import { getThemesAgentToolCatalog } from "../../features/theme/agent-tools.js";
import { discoverAllBuiltInThemes } from "../../features/theme/index.js";
import { THEME_CATALOG_DIR } from "@jini-ai/cms/themes/layout";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";
import { resolveBatchableTools } from "../batch-tool-inputs.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeThemesTools } from "../../features/theme/tool-registrations.js";
import { mapToolExecutionResult } from "@jini-ai/daemon/byok-meta-tool-result";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeThemesTools() });

/**
 * @file Covers all 4 Themes catalog entries (all wired): catalog completeness, published contracts,
 * risk cross-check, the ADR-021 authorization half (explicit-handler style — nothing in
 * `theme.ts`/`theme-files.ts` calls `authorize()` itself), and a multi-tool workflow chaining
 * list -> list_files -> read -> write -> re-read, asserting state against the REAL filesystem and
 * the REAL `loadTheme()` validator rather than a spy.
 *
 * Every test runs against a throwaway themes root laid out exactly like the real one (top-level
 * declarative themes plus a `handlebars/` engine subfolder), so writes are genuinely written and
 * the validation feedback loop the write tool exists to provide is genuinely exercised.
 */

const WORKSPACE_ID = "ws-themes-tools";
const PRINCIPAL_ID = "principal-under-test";

const DECLARATIVE_MANIFEST = JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "declarative", engine: 1 }, null, 2);
const HBS_MANIFEST = JSON.stringify({ id: "hb", name: "HB", version: "1.0.0", tier: "handlebars", engine: 1 }, null, 2);

/** A themes root with one declarative theme at the top level and one Handlebars theme in its engine subfolder. */
function makeThemesRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-themes-tools-"));

  const plain = path.join(root, "plain");
  fs.mkdirSync(path.join(plain, "templates"), { recursive: true });
  fs.writeFileSync(path.join(plain, "theme.json"), DECLARATIVE_MANIFEST, "utf8");
  fs.writeFileSync(path.join(plain, "tokens.json"), '{"--ink":"#000"}', "utf8");
  fs.writeFileSync(path.join(plain, "styles.css"), "body{margin:0}", "utf8");
  fs.writeFileSync(path.join(plain, "templates", "home.json"), '{"type":"doc","content":[]}', "utf8");
  fs.writeFileSync(path.join(plain, "templates", "entry.json"), '{"type":"doc","content":[]}', "utf8");

  const hb = path.join(root, "handlebars", "hb");
  fs.mkdirSync(path.join(hb, "templates"), { recursive: true });
  fs.writeFileSync(path.join(hb, "theme.json"), HBS_MANIFEST, "utf8");
  fs.writeFileSync(path.join(hb, "tokens.json"), "{}", "utf8");
  fs.writeFileSync(path.join(hb, "templates", "home.hbs"), "{{site.title}}", "utf8");
  fs.writeFileSync(path.join(hb, "templates", "entry.hbs"), "{{post.title}}", "utf8");

  return root;
}

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const themesDir = makeThemesRoot();

  const authorize = async (params: Record<string, unknown>) => {
    authorizeCalls.push(params);
    return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
  };

  const deps = {
    workspaceId: WORKSPACE_ID,
    resolveActiveThemeId: async () => "plain",
    themes: discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" }),
    themesDir,
    authorize,
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, authorizeCalls, themesDir };
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function themesRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }, { confirmPlanTools: ["theme_write_file"] }).filter((r) => r.descriptor.id.startsWith("theme_") || r.descriptor.id.startsWith("content_read.theme") || r.descriptor.id === "preview_reload").map((r) => [r.descriptor.id, r]));
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = themesRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = getThemesAgentToolCatalog().find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

const WIRED_THEMES_TOOL_IDS = [
  "preview_reload",
  "content_read.theme",
  "content_read.theme_page_publication",
  "theme_rescan",
  "theme_copy_file",
  "theme_edit_file",
  "theme_list_files",
  "theme_read_file",
  "theme_rename_file",
  "theme_reset_file",
  "theme_restore_trashed_file",
  "theme_trash_file",
  "theme_write_file",
];

/** The same tools as they appear in `themeAgentToolCatalog`, THIS domain's own static catalog.
 *  It still carries `theme_list`: the 2026-09-08 `content_read` collapse
 *  (assistant/content-read-tool.ts) rewrites only the FINAL wired registration list, replacing that
 *  entry with `content_read.theme` — it does not touch any domain's own catalog. So assertions
 *  about the WIRED set use `WIRED_THEMES_TOOL_IDS` above and assertions about the CATALOG use this
 *  one; collapsing them back into a single list would make one of the two silently wrong. */
const CATALOGUED_THEMES_TOOL_IDS = WIRED_THEMES_TOOL_IDS.map((id) => id === "content_read.theme" ? "theme_list" : id === "content_read.theme_page_publication" ? "theme_list_page_publications" : id);

// Tools that mutate durable state — everything else in `WIRED_THEMES_TOOL_IDS` is read-only.
const DESTRUCTIVE_WRITE_TOOL_IDS = [
  "preview_reload",
  "theme_rescan",
  "theme_write_file",
  "theme_edit_file",
  "theme_reset_file",
  "theme_rename_file",
  "theme_copy_file",
  "theme_trash_file",
  "theme_restore_trashed_file",
];

// ---------------------------------------------------------------------------
// 1. Catalog completeness
// ---------------------------------------------------------------------------

// Catalog completeness changes with the declared catalog; safety exclusions below are separate.
test("exactly the 13 themes entries are registered — nothing else", () => {
  const { deps } = fakeRouteDeps();
  assert.deepEqual([...themesRegistrations(deps).keys()].sort(), [...WIRED_THEMES_TOOL_IDS].sort());
  assert.equal(getThemesAgentToolCatalog().length, 13, "sanity: publication reads extend the themes catalog");
});

// `theme_delete_file` stays excluded pending an explicit owner call —
// see `agent-tools.ts`'s own header. `theme_rename_file` is NOT one of the excluded operations
// below: it only ever renames a FILE inside an already-discovered theme's folder, a narrower
// operation than the whole-theme `theme_rename_folder`/`theme_create`/`theme_delete` this test means
// to keep excluded (folder rename/create/delete can break the live active-theme resolution; see
// `agent-tools.ts`'s header for the full reasoning).
test("no whole-theme or file-delete operation is agent-callable anywhere in the whole assistant tool set", () => {
  const { deps } = fakeRouteDeps();
  const ids = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).map((r) => r.descriptor.id);
  for (const excluded of ["theme_delete_file", "theme_delete", "theme_create", "theme_rename_folder", "theme_rename"]) {
    assert.equal(ids.includes(excluded), false, `'${excluded}' must not be wired — see agent-tools.ts's exclusions`);
  }
});

test("an id with no DERIVED_RISK_BY_TOOL_ID classification cannot be wired (unknown operations are refused, never assumed safe)", () => {
  assert.throws(
    () =>
      assertRiskMetadataIsWirable({ toolId: "theme_delete_file", catalogEntry: {
        name: "theme_delete_file",
        description: "hypothetical",
        sideEffects: "mutates-durable-state",
        authorization: { permission: "theme.edit" },
      } }, { contributions: contributions }),
    /has no entry in DERIVED_RISK_BY_TOOL_ID/
  );
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired themes registration publishes its catalog entry's inputSchema and description verbatim", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of themesRegistrations(deps)) {
    // A `content_read.*` card's catalog entry lives in assistant/content-read-tool.ts, not this
    // domain's own static catalog, so `catalogEntry(id)` has nothing to cross-check it against.
    // Not a coverage gap: `deriveContentReadRegistrations` runs the IDENTICAL
    // `buildDomainRegistrations` gate against its OWN catalog at construction time, and this
    // file could not have built its registrations at all had that thrown.
    if (id.startsWith("content_read.")) continue;
    // A batchable tool publishes its catalog entry plus `items`, via the real `batchDescriptorFor`.
    const catalogDescriptor = { id, description: catalogEntry(id).description, inputSchema: catalogEntry(id).inputSchema };
    const [batchable] = resolveBatchableTools({ registrations: [{ ...registration, descriptor: { ...registration.descriptor, ...catalogDescriptor } }] });
    const expected = batchable
      ? batchable.mode === 'plan'
        ? withBatchInput({ registration: { ...registration, descriptor: catalogDescriptor }, tool: batchable }, { mode: 'plan' }).descriptor
        : batchDescriptorFor({ descriptor: catalogDescriptor, tool: batchable })
      : catalogDescriptor;
    assert.deepEqual(registration.descriptor.inputSchema, expected.inputSchema, `${id}'s published schema must be its catalog entry's`);
    assert.equal(registration.descriptor.description, expected.description);
  }
});

test("each catalog entry's declared risk matches what this layer derives from its handler", () => {
  for (const id of CATALOGUED_THEMES_TOOL_IDS) {
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("file writes and rescan declare durable effects; theme and file reads declare none", () => {
  for (const id of DESTRUCTIVE_WRITE_TOOL_IDS) {
    assert.equal(catalogEntry(id).sideEffects, "mutates-durable-state", `${id} should be durable`);
  }
  for (const id of ["theme_list", "theme_list_files", "theme_read_file"]) {
    assert.equal(catalogEntry(id).sideEffects, "none");
  }
});

test("reads and theme lifecycle tools require theme.set; file writes require theme.edit", () => {
  for (const id of ["theme_list", "theme_list_files", "theme_read_file"]) {
    assert.equal(catalogEntry(id).authorization.permission, "theme.set");
  }
  for (const id of DESTRUCTIVE_WRITE_TOOL_IDS) {
    const permission = id === "theme_rescan" || id === "preview_reload" ? "theme.set" : "theme.edit";
    assert.equal(catalogEntry(id).authorization.permission, permission, `${id} should require ${permission}`);
  }
});

// ---------------------------------------------------------------------------
// 3. Authorization (ADR-021 §2, explicit-handler style)
// ---------------------------------------------------------------------------

test("every themes tool refuses when authorize() denies, and performs no work", async () => {
  const { deps, themesDir } = fakeRouteDeps({ allow: false });
  const before = fs.readFileSync(path.join(themesDir, "plain", "tokens.json"), "utf8");

  const calls: Array<[string, Record<string, unknown>]> = [
    ["content_read.theme", {}],
    ["theme_list_files", { themeId: "plain" }],
    ["theme_read_file", { themeId: "plain", path: "tokens.json" }],
    ["theme_write_file", { themeId: "plain", path: "tokens.json", content: "{}" }],
    ["theme_edit_file", { themeId: "plain", path: "tokens.json", oldString: "{}", newString: "{ }" }],
    ["theme_reset_file", { themeId: "plain", path: "tokens.json" }],
    ["theme_rename_file", { themeId: "plain", path: "tokens.json", name: "tokens2.json" }],
    ["theme_copy_file", { themeId: "plain", path: "tokens.json" }],
    ["theme_trash_file", { themeId: "plain", path: "styles.css" }],
    ["theme_restore_trashed_file", { themeId: "plain", trashedPath: ".trash/1/styles.css" }],
  ];
  for (const [id, input] of calls) {
    await assert.rejects(() => wired(deps, id).handler(executionContext(input)), /not authorized/, `${id} must refuse`);
  }
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "tokens.json"), "utf8"), before, "a denied write must not touch disk");
});

test("each themes tool checks exactly the permission its catalog entry declares", async () => {
  const { deps, authorizeCalls, themesDir } = fakeRouteDeps();
  fs.cpSync(path.join(themesDir, "plain"), path.join(themesDir, THEME_CATALOG_DIR, "declarative", "plain"), { recursive: true });
  const registrations = new Map(buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).map((r) => [r.descriptor.id, r]));

  async function checkPermission(toolId: string, input: Record<string, unknown>) {
    authorizeCalls.length = 0;
    const emitted: unknown[] = [];
    const result = await registrations.get(toolId)!.handler(executionContext(input), { emitSurface: async (s) => void emitted.push(s) });
    if (toolId === "theme_trash_file") {
      assert.equal(emitted.length, 0, "reversible theme trash runs without a policy approval card");
    }
    const permission = toolId === 'content_read.theme' ? 'theme.set' : catalogEntry(toolId).authorization.permission;
    const expectedCalls = ['theme_write_file', 'theme_edit_file', 'theme_reset_file'].includes(toolId) ? 2 : 1;
    assert.deepEqual(authorizeCalls.map((call) => [call.permission, call.principalId, call.workspaceId]),
      Array.from({ length: expectedCalls }, () => [permission, PRINCIPAL_ID, WORKSPACE_ID]),
      `${toolId} must check its declared permission before review and again before replacement`);
    return result;
  }
  await checkPermission("theme_read_file", { themeId: "plain", path: "tokens.json" });
  assert.equal(authorizeCalls.at(-1)?.permission, "theme.set");

  await checkPermission("theme_write_file", { themeId: "plain", path: "tokens.json", content: "{}" });
  assert.equal(authorizeCalls.at(-1)?.permission, "theme.edit");
  await checkPermission("content_read.theme", {});
  await checkPermission("theme_list_files", { themeId: "plain" });
  await checkPermission("theme_edit_file", { themeId: "plain", path: "styles.css", oldString: "margin:0", newString: "margin:1px" });
  await checkPermission("theme_reset_file", { themeId: "plain", path: "tokens.json" });
  await checkPermission("theme_rename_file", { themeId: "plain", path: "styles.css", name: "main.css" });
  await checkPermission("theme_copy_file", { themeId: "plain", path: "main.css" });
  const trashed = await checkPermission("theme_trash_file", { themeId: "plain", path: "main-1.css" }) as { trashedPath: string; trashed: boolean };
  assert.equal(trashed.trashed, true);
  await checkPermission("theme_restore_trashed_file", { themeId: "plain", trashedPath: trashed.trashedPath });
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "main-1.css"), "utf8"), "body{margin:1px}");
});

// ---------------------------------------------------------------------------
// 4. Read behavior
// ---------------------------------------------------------------------------

test("theme_list returns every discovered theme with id/name/tier/status/errors, and never leaks the server's filesystem path", async () => {
  const { deps } = fakeRouteDeps();
  const result = (await wired(deps, "content_read.theme").handler(executionContext({}))) as { themes: Array<Record<string, unknown>> };

  assert.deepEqual(result.themes.map((t) => t.id).sort(), ["hb", "plain"]);
  for (const theme of result.themes) {
    assert.equal(theme.status, "valid", `expected fixture theme '${String(theme.id)}' to be valid`);
    assert.deepEqual(theme.errors, []);
    assert.equal("dir" in theme, false, "the absolute host path must not reach the model");
    assert.equal("templates" in theme, false, "whole template bodies must not be dumped into a list response");
  }
});

test("theme_list filters by tier and by status", async () => {
  const { deps } = fakeRouteDeps();
  const byTier = (await wired(deps, "content_read.theme").handler(executionContext({ tier: "handlebars" }))) as { themes: Array<{ id: string }> };
  assert.deepEqual(byTier.themes.map((t) => t.id), ["hb"]);

  const byStatus = (await wired(deps, "content_read.theme").handler(executionContext({ status: "invalid" }))) as { themes: unknown[] };
  assert.deepEqual(byStatus.themes, []);
});

test("theme_list_files lists every file in one theme's folder, relative to it", async () => {
  const { deps } = fakeRouteDeps();
  const result = (await wired(deps, "theme_list_files").handler(executionContext({ themeId: "plain" }))) as { files: string[] };
  assert.deepEqual(result.files, ["styles.css", "templates/entry.json", "templates/home.json", "theme.json", "tokens.json"]);
});

test("theme_read_file returns the raw file content", async () => {
  const { deps } = fakeRouteDeps();
  const result = (await wired(deps, "theme_read_file").handler(executionContext({ themeId: "plain", path: "theme.json" }))) as { content: string };
  assert.equal(result.content, DECLARATIVE_MANIFEST);
});

test("an unknown themeId is a schema-decorated refusal naming the themes that do exist", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => wired(deps, "theme_read_file").handler(executionContext({ themeId: "nope", path: "theme.json" })),
    (err: Error) => /theme 'nope' was not found/.test(err.message) && /discovered themes are: hb, plain/.test(err.message)
  );
});

test("theme_write_file: missing theme error tells the agent to create it first with theme_duplicate", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const registry = createToolRegistry({});
  registry.register(wired(deps, "theme_write_file"));
  const executor = createToolExecutor({ registry });

  const outcome = await executor.execute({
    principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, toolId: "theme_write_file",
    input: { themeId: "apple", path: "styles.css", content: "body{color:red}" },
  });
  const result = mapToolExecutionResult({ result: outcome, toolId: "theme_write_file" });

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.errorKind, "validation");
  assert.equal(result.isError, true);
  assert.equal(typeof result.content, "string");
  if (typeof result.content !== "string") assert.fail("expected model-readable error text");
  assert.match(result.content, /theme 'apple' was not found/);
  assert.match(result.content, /discovered themes are: hb, plain/);
  assert.equal(fs.existsSync(path.join(themesDir, "apple")), false, "a refused write must not create a theme");
  assert.match(result.content, /\btheme_duplicate\b/, "name the tool that creates the missing theme");
  assert.match(result.content, /\b(?:first|before)\b/i, "creation must precede theme_write_file");
});

// ---------------------------------------------------------------------------
// 5. Containment, enforced through the TOOL surface (not just the module).
// ---------------------------------------------------------------------------

test("theme_read_file and theme_write_file both refuse a ../ escape out of the theme's folder", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const victim = path.join(themesDir, "handlebars", "hb", "theme.json");
  const before = fs.readFileSync(victim, "utf8");

  for (const escapeAttempt of ["../handlebars/hb/theme.json", "../../etc/passwd", "templates/../../../escaped.txt"]) {
    await assert.rejects(
      () => wired(deps, "theme_read_file").handler(executionContext({ themeId: "plain", path: escapeAttempt })),
      /outside the theme folder|must be relative/,
      `read of ${escapeAttempt} must be refused`
    );
    await assert.rejects(
      () => wired(deps, "theme_write_file").handler(executionContext({ themeId: "plain", path: escapeAttempt, content: "PWNED" })),
      /outside the theme folder|must be relative/,
      `write of ${escapeAttempt} must be refused`
    );
  }

  assert.equal(fs.readFileSync(victim, "utf8"), before, "a sibling theme must be untouched");
});

test("theme_write_file refuses an absolute path", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const outside = path.join(themesDir, "..", "escaped.txt");
  await assert.rejects(
    () => wired(deps, "theme_write_file").handler(executionContext({ themeId: "plain", path: outside, content: "PWNED" })),
    /must be relative to the theme folder/
  );
  assert.equal(fs.existsSync(outside), false);
});

// ---------------------------------------------------------------------------
// 6. The write feedback loop — the reason this domain exists in this shape.
// ---------------------------------------------------------------------------

test("theme_write_file writes the file and reports the theme still valid", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const result = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "plain", path: "styles.css", content: "body{color:red}" })
  )) as { status: string; errors: string[]; bytesWritten: number };

  assert.equal(result.status, "valid");
  assert.deepEqual(result.errors, []);
  assert.equal(result.bytesWritten, "body{color:red}".length);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), "body{color:red}");
});

test("theme_write_file refuses to overwrite an existing file past the 1 MB read limit without overwriteOversized, and leaves its bytes", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const target = path.join(themesDir, "plain", "styles.css");
  const original = "x".repeat(1_000_001);
  fs.writeFileSync(target, original, "utf8");

  await assert.rejects(
    () => wired(deps, "theme_write_file").handler(executionContext({ themeId: "plain", path: "styles.css", content: "body{}" })),
    (err: Error) =>
      err.message.includes("file 'styles.css' exceeds the 1000000-byte readable limit; overwriting it requires overwriteOversized: true")
  );
  assert.equal(fs.readFileSync(target, "utf8"), original);
});

test("theme_write_file with overwriteOversized: true replaces an existing file past the 1 MB read limit", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const target = path.join(themesDir, "plain", "styles.css");
  fs.writeFileSync(target, "x".repeat(1_000_001), "utf8");

  const result = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "plain", path: "styles.css", content: "body{}", overwriteOversized: true })
  )) as { status: string; bytesWritten: number };

  assert.equal(result.status, "valid");
  assert.equal(result.bytesWritten, 6);
  assert.equal(fs.readFileSync(target, "utf8"), "body{}");
});

test("theme_write_file's published schema and description carry the overwriteOversized flag", () => {
  const entry = catalogEntry("theme_write_file");
  const properties = (entry.inputSchema as { properties: Record<string, { type: string }> }).properties;
  assert.equal(properties.overwriteOversized?.type, "boolean");
  assert.match(entry.description, /overwriteOversized: true/);
});

test("writing INVALID JSON reports status 'invalid' with a naming error — the immediate feedback an editing agent needs", async () => {
  const { deps } = fakeRouteDeps();
  const result = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "plain", path: "tokens.json", content: "{ not json" })
  )) as { status: string; errors: string[] };

  assert.equal(result.status, "invalid");
  assert.ok(result.errors.some((e) => e.startsWith("tokens.json:")), `expected a tokens.json error, got ${JSON.stringify(result.errors)}`);
});

test("writing a Handlebars template with a disallowed construct reports status 'invalid' naming the file and the construct", async () => {
  const { deps } = fakeRouteDeps();
  const result = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "hb", path: "templates/home.hbs", content: "{{> leak}}" })
  )) as { status: string; errors: string[] };

  assert.equal(result.status, "invalid");
  assert.ok(result.errors.some((e) => /templates\/home\.hbs:.*disallowed partial "leak"/.test(e)), JSON.stringify(result.errors));
});

test("writing a Liquid template with a disallowed tag into a templated theme is caught by the SAME loader a human edit goes through", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  // Convert `plain` to the templated tier in place, through the tool itself.
  await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "plain", path: "theme.json", content: JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "templated", engine: 1 }) })
  );
  await wired(deps, "theme_write_file").handler(executionContext({ themeId: "plain", path: "templates/entry.liquid", content: "{{ post.title }}" }));
  const result = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "plain", path: "templates/home.liquid", content: '{% include "leak" %}' })
  )) as { status: string; errors: string[] };

  assert.equal(result.status, "invalid");
  assert.ok(result.errors.some((e) => /templates\/home\.liquid:.*disallowed tag "include"/.test(e)), JSON.stringify(result.errors));
  // The file WAS written — validation reports on it, it does not silently discard the agent's work.
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "templates", "home.liquid"), "utf8"), '{% include "leak" %}');
});

test("a successful write refreshes the live routeDeps.themes entry, so the running site serves the edit", async () => {
  const { deps } = fakeRouteDeps();
  await wired(deps, "theme_write_file").handler(
    executionContext({ themeId: "hb", path: "theme.json", content: JSON.stringify({ id: "hb", name: "Renamed HB", version: "2.0.0", tier: "handlebars", engine: 1 }) })
  );

  const live = deps.themes.find((t) => t.manifest.id === "hb");
  assert.equal(live?.manifest.name, "Renamed HB");
  assert.equal(live?.manifest.version, "2.0.0");
  assert.equal(live?.status, "valid");
});

test("an invalid write is reflected in the live theme list too — theme_list immediately reports what theme_write_file just reported", async () => {
  const { deps } = fakeRouteDeps();
  await wired(deps, "theme_write_file").handler(executionContext({ themeId: "hb", path: "templates/home.hbs", content: "{{{post.title}}}" }));

  const listed = (await wired(deps, "content_read.theme").handler(executionContext({ status: "invalid" }))) as { themes: Array<{ id: string; errors: string[] }> };
  assert.deepEqual(listed.themes.map((t) => t.id), ["hb"]);
  assert.ok(listed.themes[0].errors.some((e) => /disallowed raw output/.test(e)), JSON.stringify(listed.themes[0].errors));
});

// ---------------------------------------------------------------------------
// 7. Multi-tool workflow — the loop an editing agent actually runs.
// ---------------------------------------------------------------------------

test("list -> list_files -> read -> write -> re-read stays consistent across the whole sequence", async () => {
  const { deps } = fakeRouteDeps();

  const listed = (await wired(deps, "content_read.theme").handler(executionContext({ tier: "handlebars" }))) as { themes: Array<{ id: string }> };
  const themeId = listed.themes[0].id;

  const files = (await wired(deps, "theme_list_files").handler(executionContext({ themeId }))) as { files: string[] };
  assert.ok(files.files.includes("templates/home.hbs"));

  const read = (await wired(deps, "theme_read_file").handler(executionContext({ themeId, path: "templates/home.hbs" }))) as { content: string };
  assert.equal(read.content, "{{site.title}}");

  const nextSource = "{{#each posts}}<li>{{title}}</li>{{/each}}";
  const written = (await wired(deps, "theme_write_file").handler(
    executionContext({ themeId, path: "templates/home.hbs", content: nextSource })
  )) as { status: string };
  assert.equal(written.status, "valid");

  const reread = (await wired(deps, "theme_read_file").handler(executionContext({ themeId, path: "templates/home.hbs" }))) as { content: string };
  assert.equal(reread.content, nextSource);

  // A brand-new file also shows up in a subsequent listing.
  await wired(deps, "theme_write_file").handler(executionContext({ themeId, path: "templates/post.hbs", content: "{{post.title}}" }));
  const filesAfter = (await wired(deps, "theme_list_files").handler(executionContext({ themeId }))) as { files: string[] };
  assert.ok(filesAfter.files.includes("templates/post.hbs"));
});
