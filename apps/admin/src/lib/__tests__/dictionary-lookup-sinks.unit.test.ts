import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * @file Guards the S-I18N sweep's one lesson: swapping a feature's exported `t` onto
 * `createDictionaryTranslator` does nothing for a hook, rules file, or component that still builds
 * its own `DICT[locale]?.[key] ?? key` closure inline. That shape skips `COMMON_I18N`, so shared
 * words (Save, Cancel, Delete, …) render English in every locale whose feature block does not carry
 * them. The sweep found and rewired these sites by hand (75844acca, bf8d677b7, 46fcca2ba,
 * 94c2c97f4, ff93d7635, ae735f901, 5abddceb1, 71355af86, 888bcfd57, 0abe40ff7, 6c46608c2);
 * nothing stopped the next one.
 *
 * The rule, checked over every non-test source file under `src/`: a locale dictionary constant
 * (`const X_DICT: Record<string, Record<string, string>>`, or `_I18N`/`_DICTIONARY`) may be indexed
 * only by the Jini translator. COMMON_I18N may be imported as its commonDictionary binding;
 * feature dictionaries stay local. Every consumer goes through its dictionary's exported translator.
 */

const SRC = path.resolve(__dirname, "../..");

/** Translator factories whose `commonDictionary` option is the sanctioned COMMON_I18N binding: the shared
 *  one, and Jini feature translators that layer a host dictionary over the package's and take the host's
 *  common dictionary through the same option (`@jini-ai/admin/source-control/source-control-i18n`). */
const TRANSLATOR_FACTORIES = new Set(["createDictionaryTranslator", "createSourceControlTranslator"]);

/** K4-i18n-common factories (`create<X>Dictionary({ commonDictionary, ... })`, coordinator decision 3) take
 *  COMMON_I18N as the REQUIRED `commonDictionary` field of their FIRST argument; only that exact binding
 *  is a sanctioned sink, so any other key or factory still reports. */
const COMMON_FIRST_ARG_FACTORIES = new Set(["createMembersTranslator", "createPageEditorTranslator", "createPluginsDictionary"]);

/** Indexed lookups that are allowed, each with its reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  // Owner-local assembly of the shared fallback dictionary, not a translation-time lookup.
  "lib/i18n-common.ts:DRAFT_RECOVERY_I18N": "common dictionary initialization",
  "lib/i18n-common.ts:CODE_WRAP_I18N": "common dictionary initialization",
  // The dock dictionaries moved to `@jini-ai/admin`; these are the product-naming entries this app
  // keeps and hands to the package's dock `t` / `createChatI18nAdapter` as `hostDictionary`. The
  // package translator does the lookup (and the common-dictionary fallback), not this app.
  "app-i18n.ts:ASSISTANT_DOCK_HOST_I18N": "host overlay for the Jini dock translator",
  "app-i18n.ts:CHAT_PANE_HOST_I18N": "host overlay for the Jini chat adapter",
};

/** Each registered owner assembles its translator; fragments are initialization inputs only. */
const ASSEMBLED: Record<string, string> = {
  "features/forms/forms-i18n.ts:FORMS_FIELD_SETTINGS_I18N": "FORMS_DICT",
  "features/forms/forms-i18n.ts:FORMS_LEAVE_GUARD_I18N": "FORMS_DICT",
  "features/email/email-i18n.ts:EMAIL_TABS_DICT": "EMAIL_DICT",
  "features/skills/skills-i18n.ts:SKILLS_PAGE_DICT": "dictionary",
};

/** The Posts factory composes this Jini fragment at initialization. Keep any raw use checked. */
function isPostsEditorFailureBinding(node: ts.Identifier, source: ts.SourceFile): boolean {
  const property = node.parent;
  if (!ts.isPropertyAssignment(property) || property.initializer !== node ||
    property.name.getText(source) !== "editorFailureDictionary" ||
    !ts.isObjectLiteralExpression(property.parent)) return false;
  const call = property.parent.parent;
  return ts.isCallExpression(call) && call.expression.getText(source) === "createPostsDictionary" &&
    call.arguments[0] === property.parent;
}

const ASSISTANT_DICTIONARY_PATH = "features/ai-assistant/ai-assistant-i18n.ts";
const SITES_DICTIONARY_PATH = "features/sites/sites-i18n.ts";
const FEATURE_FRAGMENTS: Readonly<Record<string, readonly string[]>> = {
  [ASSISTANT_DICTIONARY_PATH]: ["AI_ASSISTANT_LAYOUT_DICT", "VISITOR_TOOLS_DICT"],
  [SITES_DICTIONARY_PATH]: ["SITE_TRANSFER_DICT", "SITES_SETTINGS_DICT"],
};

/** Dictionary fragments may feed the owner’s merge at initialization. They may not bypass its translator. */
function isFeatureAssembly(node: ts.Identifier, source: ts.SourceFile, ownerPath: string): boolean {
  const parent = node.parent;
  const name = node.text;
  if (ownerPath === ASSISTANT_DICTIONARY_PATH) {
    if (FEATURE_FRAGMENTS[ownerPath].includes(name) && ts.isVariableDeclaration(parent) && parent.initializer === node) {
      const alias = name === "AI_ASSISTANT_LAYOUT_DICT" ? "layout" : "tools";
      return parent.name.getText(source) === alias &&
        ts.isFunctionDeclaration(parent.parent.parent.parent.parent) &&
        parent.parent.parent.parent.parent.name?.text === "composeAiAssistantDictionary";
    }
    return name === "AI_ASSISTANT_DICT" && ts.isPropertyAssignment(parent) &&
      parent.getText(source) === "base: AI_ASSISTANT_DICT" &&
      ts.isObjectLiteralExpression(parent.parent) && ts.isCallExpression(parent.parent.parent) &&
      parent.parent.parent.getText(source) === "composeAiAssistantDictionary({ base: AI_ASSISTANT_DICT })";
  }
  if (ownerPath === "features/sites/site-transfer-i18n.ts") {
    return name === "SITE_TRANSFER_DICT" && ts.isPropertyAssignment(parent) &&
      parent.getText(source) === "dictionary: SITE_TRANSFER_DICT" &&
      ts.isObjectLiteralExpression(parent.parent) && ts.isCallExpression(parent.parent.parent) &&
      parent.parent.parent.expression.getText(source) === "addTransferCopy" &&
      ts.isExpressionStatement(parent.parent.parent.parent) && ts.isSourceFile(parent.parent.parent.parent.parent);
  }
  if (ownerPath !== SITES_DICTIONARY_PATH || name === "COMMON_I18N") return false;
  if (ts.isArrayLiteralExpression(parent) && ts.isVariableDeclaration(parent.parent)) {
    return parent.parent.name.getText(source) === "overlays" && ts.isSourceFile(parent.parent.parent.parent.parent);
  }
  if (name !== "SITES_DICT") return false;
  return (ts.isCallExpression(parent) && parent.getText(source) === "Reflect.get(SITES_DICT, locale)" &&
    ts.isBinaryExpression(parent.parent) && parent.parent.getText(source) === "Reflect.get(SITES_DICT, locale) === undefined") ||
    (ts.isPropertyAssignment(parent) && parent.getText(source) === "base: SITES_DICT" &&
      ts.isObjectLiteralExpression(parent.parent) && ts.isCallExpression(parent.parent.parent) &&
      parent.parent.parent.getText(source) === "mergeLocaleOverlays({ base: SITES_DICT }, { overlays })");
}

const DECLARATION = /\bconst\s+([A-Z][A-Z0-9_]*_(?:DICT|I18N|DICTIONARY))\s*:\s*Record<\s*string\s*,\s*Record<\s*string\s*,\s*string\s*>\s*>/g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Email and Skills assemble fragments in maps at initialization, not during translation.
 * Match the owning initializer exactly so registering the fragment cannot permit runtime reads. */
function isMappedAssembly({ node, source, target }: { node: ts.Identifier; source: ts.SourceFile; target: string }, _options = {}): boolean {
  const initializers: Record<string, string> = {
    EMAIL_DICT: "Object.fromEntries(Object.entries(BASE_EMAIL_DICT).map(([locale,dictionary])=>[locale,{...dictionary,...EMAIL_TABS_DICT[locale]}]),)",
    dictionary: "Object.fromEntries(Object.entries(SKILLS_DICT).map(([locale,confirmation])=>[locale,{...SKILLS_PAGE_DICT[locale],...confirmation}]))",
  };
  if (!initializers[target]) return false;
  let statement: ts.Node = node;
  while (statement.parent && statement.parent !== source) statement = statement.parent;
  if (!ts.isVariableStatement(statement)) return false;
  const declaration = statement.declarationList.declarations.find(item => item.name.getText(source) === target);
  return declaration?.initializer?.getText(source).replace(/\s+/g, "") === initializers[target];
}

/** Registered fragments are accepted only by their owning module's assembly expression. */
function isImportedAssembly({ node, source, target }: { node: ts.Identifier; source: ts.SourceFile; target?: string }, _options = {}): boolean {
  if (!target) return false;
  const call = node.parent;
  const merge = ts.isCallExpression(call) && call.expression.getText(source) === "mergeDictionaryTranslations" &&
    call.arguments[1] === node && call.arguments[0]?.getText(source) === target &&
    ts.isExpressionStatement(call.parent) && call.parent.parent === source;
  return merge || isMappedAssembly({ node, source, target });
}

/**
 * Every consumer reference to a declared dictionary constant, including namespace/alias access,
 * minus {@link ALLOWED}. Pure over its input so the detector itself is testable on a fixture.
 */
/** Host translator factories that receive `COMMON_I18N` as `commonDictionary` in their first argument. */
const COMMON_DICTIONARY_FACTORIES: ReadonlySet<string> = new Set(["createMembersTranslator", "createPageEditorTranslator", "createDashboardTranslator"]);

function findInlineDictionaryLookups(files: ReadonlyArray<{ path: string; source: string }>): string[] {
  const parsed = files.map((f) => ({ ...f, ast: ts.createSourceFile(f.path, f.source, ts.ScriptTarget.Latest, true, f.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS) }));
  const names = new Set<string>();
  const owners = new Map<string, Set<string>>();
  for (const f of parsed) {
    const own = new Set<string>();
    function declarations(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && node.type) {
        // Initializers can contain entire dictionaries; only the binding and type declare one.
        for (const match of `const ${node.name.getText(f.ast)}: ${node.type.getText(f.ast)}`.matchAll(DECLARATION)) own.add(match[1]);
      }
      ts.forEachChild(node, declarations);
    }
    declarations(f.ast);
    // Exported aliases still expose the same raw dictionary to consumers.
    for (const statement of f.ast.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer && ts.isIdentifier(declaration.initializer) && own.has(declaration.initializer.text)) own.add(declaration.name.text);
      }
    }
    owners.set(f.path.replace(/\.tsx?$/, ""), own);
    for (const name of own) names.add(name);
  }
  const hits = new Set<string>();
  for (const f of parsed) {
    const own = owners.get(f.path.replace(/\.tsx?$/, ""))!;
    const namespaces = new Map<string, Set<string>>();
    for (const statement of f.ast.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f.path), statement.moduleSpecifier.text)).replace(/\.tsx?$/, "");
        namespaces.set(bindings.name.text, owners.get(target) ?? new Set());
      }
    }
    function report(name: string, kind: string): void {
      if (!ALLOWED[`${f.path}:${name}`]) hits.add(`${f.path}: ${kind} ${name}`);
    }
    function isConstruction(node: ts.Identifier): boolean {
      if (!own.has(node.text)) {
        return isImportedAssembly({ node, source: f.ast, target: ASSEMBLED[`${f.path}:${node.text}`] });
      }
      let statement: ts.Node = node;
      while (statement.parent && statement.parent !== f.ast) statement = statement.parent;
      const parent = node.parent;
      if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name) && own.has(parent.name.text)) return true;
      if (ts.isCallExpression(parent) && parent.expression.getText(f.ast) === "mergeDictionaryTranslations" && ts.isExpressionStatement(statement)) return true;
      // Owner-local augmentation is allowed only in module initialization, never in a translator body.
      if (ts.isVariableStatement(statement)) {
        const declaration = statement.declarationList.declarations.find((decl) => node.pos >= decl.pos && node.end <= decl.end);
        if (!declaration?.initializer || ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) return false;
        const access = ts.isPropertyAccessExpression(parent) ? parent.parent : parent;
        if (ts.isCallExpression(access) && /^Object\.(entries|values|keys)$/.test(access.expression.getText(f.ast))) return true;
      }
      if (ts.isForOfStatement(statement) || ts.isExpressionStatement(statement)) {
        if (ts.isCallExpression(parent) && /^Object\.(entries|values)$/.test(parent.expression.getText(f.ast))) return true;
        if (ts.isCallExpression(parent) && parent.expression.getText(f.ast) === "Object.assign" && parent.arguments[0] === node) return true;
        const access = ts.isElementAccessExpression(parent) ? parent.parent : parent;
        if (ts.isCallExpression(access) && access.expression.getText(f.ast) === "Object.assign" && access.arguments[0] === parent) return true;
        if (ts.isCallExpression(parent) && parent.expression.getText(f.ast) === "Reflect.get" && ts.isCallExpression(parent.parent)) {
          return parent.parent.expression.getText(f.ast) === "Object.assign" && parent.parent.arguments[0] === parent;
        }
        if (ts.isCallExpression(parent) && parent.expression.getText(f.ast) === "mergeDictionaryTranslations") return true;
      }
      return false;
    }
    const postsOwner = f.path === "features/posts/posts-i18n.ts";
    function visit(node: ts.Node): void {
      const postsFragmentImport = postsOwner && ts.isImportSpecifier(node) &&
        (node.propertyName ?? node.name).text === "EDITOR_FAILURE_DICT" &&
        node.parent.parent.parent.moduleSpecifier.getText(f.ast).slice(1, -1) === "@jini-ai/admin/shell/lib/editor-failure-i18n";
      if (ts.isImportSpecifier(node) && !postsFragmentImport && names.has((node.propertyName ?? node.name).text) &&
        (node.propertyName ?? node.name).text !== "COMMON_I18N" &&
        !ASSEMBLED[`${f.path}:${(node.propertyName ?? node.name).text}`] &&
        !FEATURE_FRAGMENTS[f.path]?.includes((node.propertyName ?? node.name).text)) {
        report((node.propertyName ?? node.name).text, "imports");
      }
      if (ts.isIdentifier(node) && names.has(node.text)) {
        const parent = node.parent;
        const declaration = ts.isVariableDeclaration(parent) && parent.name === node;
        const syntaxName = ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) ||
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node);
        const call = ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)
          ? parent.parent.parent : parent;
        const translator = ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
          TRANSLATOR_FACTORIES.has(call.expression.text) &&
          (call.arguments[0] === node || (ts.isPropertyAssignment(parent) &&
            parent.initializer === node &&
            ((parent.name.getText(f.ast) === "featureDictionary" && call.arguments[0] === parent.parent) ||
             (node.text === "COMMON_I18N" && parent.name.getText(f.ast) === "commonDictionary" && call.arguments[1] === parent.parent))));
        // The Members and Page-editor translator factories take the shared dictionary as `commonDictionary`
        // in their first (options) argument; any other position or name stays rejected.
        const commonFactory = ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
          COMMON_DICTIONARY_FACTORIES.has(call.expression.text) && ts.isPropertyAssignment(parent) &&
          node.text === "COMMON_I18N" && parent.initializer === node &&
          parent.name.getText(f.ast) === "commonDictionary" && call.arguments[0] === parent.parent;
        // K4-i18n-common: a Jini `create<X>Dictionary({ commonDictionary: COMMON_I18N })` factory call is the
        // host binding of a moved dictionary — the factory builds the translator, so COMMON_I18N is still
        // only ever the translator's fallback layer.
        const hostFactoryBinding = node.text === "COMMON_I18N" && ts.isPropertyAssignment(parent) &&
          parent.name.getText(f.ast) === "commonDictionary" && ts.isObjectLiteralExpression(parent.parent) &&
          ts.isCallExpression(parent.parent.parent) && ts.isIdentifier(parent.parent.parent.expression) &&
          /^create[A-Z]\w*Dictionary$/.test(parent.parent.parent.expression.text) &&
          parent.parent.parent.arguments[0] === parent.parent;
        if (!declaration && !syntaxName && !translator && !commonFactory && !hostFactoryBinding &&
          !(postsOwner && node.text === "EDITOR_FAILURE_DICT" && isPostsEditorFailureBinding(node, f.ast)) && !isConstruction(node) && !isFeatureAssembly(node, f.ast, f.path)) {
          report(node.text, ts.isElementAccessExpression(parent) && parent.expression === node ? "indexes" : "references");
        }
      }
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression)) {
        const name = ts.isPropertyAccessExpression(node) ? node.name.text :
          node.argumentExpression && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
        if (name && namespaces.get(node.expression.text)?.has(name)) report(name, "references");
      }
      ts.forEachChild(node, visit);
    }
    visit(f.ast);
  }
  return [...hits].sort();
}

describe("findInlineDictionaryLookups: the detector", () => {
  // The exact pre-sweep shapes from 75844acca^ (widgets): the dict file's own no-fallback `t`, and
  // a hook importing the raw dictionary to build its own closure.
  const DICT_FILE = {
    path: "features/widgets/widgets-i18n.ts",
    source: [
      "export const WIDGETS_DICT: Record<string, Record<string, string>> = { es: {} };",
      "export function t(locale: string, key: string): string {",
      "  return WIDGETS_DICT[locale]?.[key] ?? key;",
      "}",
    ].join("\n"),
  };
  const HOOK_FILE = {
    path: "features/widgets/hooks/use-widgets-library.hooks.ts",
    source: [
      'import { WIDGETS_DICT, t as translate } from "../widgets-i18n";',
      "const t = (key: string): string => WIDGETS_DICT[locale]?.[key] ?? key;",
    ].join("\n"),
  };

  it("flags a dictionary file's own inline lookup and a hook that imports and indexes the raw dict", () => {
    expect(findInlineDictionaryLookups([DICT_FILE, HOOK_FILE])).toEqual([
      "features/widgets/hooks/use-widgets-library.hooks.ts: imports WIDGETS_DICT",
      "features/widgets/hooks/use-widgets-library.hooks.ts: indexes WIDGETS_DICT",
      "features/widgets/widgets-i18n.ts: indexes WIDGETS_DICT",
    ]);
  });

  it("passes the post-sweep shape: the dict only feeds createDictionaryTranslator", () => {
    const fixed = {
      path: DICT_FILE.path,
      source: [
        "export const WIDGETS_DICT: Record<string, Record<string, string>> = { es: {} };",
        "import { COMMON_I18N } from '../../lib/i18n-common';",
        "export const t = createDictionaryTranslator({ featureDictionary: WIDGETS_DICT }, { commonDictionary: COMMON_I18N });",
      ].join("\n"),
    };
    const hook = { path: HOOK_FILE.path, source: 'import { t as translate } from "../widgets-i18n";\nconst t = (key: string) => translate(locale, key);' };
    expect(findInlineDictionaryLookups([fixed, hook])).toEqual([]);
  });

  it("ignores the shape when it only appears in a comment", () => {
    const commented = {
      path: DICT_FILE.path,
      source: "export const WIDGETS_DICT: Record<string, Record<string, string>> = {};\n/** was `WIDGETS_DICT[locale]?.[key] ?? key` */\n// WIDGETS_DICT[locale]",
    };
    expect(findInlineDictionaryLookups([commented])).toEqual([]);
  });

  it.each([
    "WIDGETS_DICT.es?.[key] ?? key",
    "Object.entries(WIDGETS_DICT)",
    "const d = WIDGETS_DICT; d[locale]?.[key] ?? key",
  ])("flags a consumer bypass: %s", (expression) => {
    const declaration = { path: DICT_FILE.path, source: "export const WIDGETS_DICT: Record<string, Record<string, string>> = {};" };
    expect(findInlineDictionaryLookups([declaration, { path: HOOK_FILE.path, source: expression }]))
      .toEqual([`${HOOK_FILE.path}: references WIDGETS_DICT`]);
  });

  it.each(["m.WIDGETS_DICT", 'm["WIDGETS_DICT"]'])("flags namespace dictionary access: %s", (access) => {
    const declaration = { path: DICT_FILE.path, source: "export const WIDGETS_DICT: Record<string, Record<string, string>> = {};" };
    expect(findInlineDictionaryLookups([declaration, { path: HOOK_FILE.path, source: `import * as m from "../widgets-i18n"; const d = ${access}; d[locale];` }]))
      .toEqual([`${HOOK_FILE.path}: references WIDGETS_DICT`]);
  });

  it("allows dictionary construction in its owner while rejecting consumer enumeration", () => {
    const declaration = { path: DICT_FILE.path, source: [
      "export const WIDGETS_DICT: Record<string, Record<string, string>> = {};",
      "const DETAIL_DICT: Record<string, Record<string, string>> = {};",
      "for (const [locale, detail] of Object.entries(DETAIL_DICT)) { Object.assign(Reflect.get(WIDGETS_DICT, locale), detail); }",
      "export const t = createDictionaryTranslator(WIDGETS_DICT);",
    ].join("\n") };
    expect(findInlineDictionaryLookups([declaration])).toEqual([]);
    expect(findInlineDictionaryLookups([declaration, { path: HOOK_FILE.path, source: "Object.entries(WIDGETS_DICT)" }]))
      .toEqual([`${HOOK_FILE.path}: references WIDGETS_DICT`]);
  });

  it("allows registered Forms fragments only in their owner's top-level assembly", () => {
    const fragment = { path: "features/forms/forms-field-settings-i18n.ts", source: "export const FORMS_FIELD_SETTINGS_I18N: Record<string, Record<string, string>> = {};" };
    const owner = { path: "features/forms/forms-i18n.ts", source: [
      'import { FORMS_FIELD_SETTINGS_I18N } from "./forms-field-settings-i18n";',
      "export const FORMS_DICT: Record<string, Record<string, string>> = {};",
      "mergeDictionaryTranslations(FORMS_DICT, FORMS_FIELD_SETTINGS_I18N);",
      "export const t = createDictionaryTranslator(FORMS_DICT);",
    ].join("\n") };
    expect(findInlineDictionaryLookups([fragment, owner])).toEqual([]);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: owner.source + "\nconst bypass = FORMS_FIELD_SETTINGS_I18N.es[key];" }]))
      .toEqual(["features/forms/forms-i18n.ts: references FORMS_FIELD_SETTINGS_I18N"]);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: owner.source.replace("mergeDictionaryTranslations(FORMS_DICT, FORMS_FIELD_SETTINGS_I18N);", "function t() { mergeDictionaryTranslations(FORMS_DICT, FORMS_FIELD_SETTINGS_I18N); }") }]))
      .toEqual(["features/forms/forms-i18n.ts: references FORMS_DICT", "features/forms/forms-i18n.ts: references FORMS_FIELD_SETTINGS_I18N"]);
  });

  it("allows Email's initialization map but rejects later lookups and translator-body assembly", () => {
    const fragment = { path: "features/email/email-tabs-i18n.ts", source: "export const EMAIL_TABS_DICT: Record<string, Record<string, string>> = { es: {} };" };
    const initializer = "Object.fromEntries(Object.entries(BASE_EMAIL_DICT).map(([locale, dictionary]) => [locale, { ...dictionary, ...EMAIL_TABS_DICT[locale] }]),)";
    const owner = { path: "features/email/email-i18n.ts", source: [
      'import { EMAIL_TABS_DICT } from "./email-tabs-i18n";',
      "const BASE_EMAIL_DICT: Record<string, Record<string, string>> = { es: {} };",
      `export const EMAIL_DICT: Record<string, Record<string, string>> = ${initializer};`,
      "export const t = createDictionaryTranslator({ featureDictionary: EMAIL_DICT });",
    ].join("\n") };
    expect(findInlineDictionaryLookups([fragment, owner])).toEqual([]);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: owner.source + "\nconst bypass = EMAIL_TABS_DICT.es[key];" }]))
      .toEqual(["features/email/email-i18n.ts: references EMAIL_TABS_DICT"]);
    const runtime = owner.source.replace(`= ${initializer};`, `= () => ${initializer};`);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: runtime }]))
      .toEqual(["features/email/email-i18n.ts: indexes EMAIL_TABS_DICT", "features/email/email-i18n.ts: references BASE_EMAIL_DICT"]);
  });

  it("allows Skills' initialization map while rejecting later and runtime fragment lookups", () => {
    const fragment = { path: "features/skills/skills-page-dictionary.ts", source: "export const SKILLS_PAGE_DICT: Record<string, Record<string, string>> = { es: {} };" };
    const initializer = "Object.fromEntries(Object.entries(SKILLS_DICT).map(([locale, confirmation]) => [locale, { ...SKILLS_PAGE_DICT[locale], ...confirmation }]))";
    const owner = { path: "features/skills/skills-i18n.ts", source: [
      'import { SKILLS_PAGE_DICT } from "./skills-page-dictionary";',
      "const SKILLS_DICT: Record<string, Record<string, string>> = { es: {} };",
      `const dictionary = ${initializer};`,
      "export const t = createDictionaryTranslator({ featureDictionary: dictionary });",
    ].join("\n") };
    expect(findInlineDictionaryLookups([fragment, owner])).toEqual([]);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: owner.source + "\nconst bypass = SKILLS_PAGE_DICT.es[key];" }]))
      .toEqual(["features/skills/skills-i18n.ts: references SKILLS_PAGE_DICT"]);
    const runtime = owner.source.replace(`= ${initializer};`, `= () => ${initializer};`);
    expect(findInlineDictionaryLookups([fragment, { ...owner, source: runtime }]))
      .toEqual(["features/skills/skills-i18n.ts: indexes SKILLS_PAGE_DICT", "features/skills/skills-i18n.ts: references SKILLS_DICT"]);
  });

  it("still flags an owner translator that aliases the raw dictionary", () => {
    const source = "export const WIDGETS_DICT: Record<string, Record<string, string>> = {}; export const t = (locale, key) => { const d = WIDGETS_DICT; return d[locale]?.[key] ?? key; };";
    expect(findInlineDictionaryLookups([{ path: DICT_FILE.path, source }]))
      .toEqual([`${DICT_FILE.path}: references WIDGETS_DICT`]);
  });

  it("permits the common dictionary only as the translator's optional binding", () => {
    const common = { path: "lib/i18n-common.ts", source: "export const COMMON_I18N: Record<string, Record<string, string>> = {};" };
    const consumer = { path: HOOK_FILE.path, source: "import { COMMON_I18N } from '../../../lib/i18n-common'; const t = (key) => COMMON_I18N[locale]?.[key] ?? key;" };
    expect(findInlineDictionaryLookups([common, consumer])).toEqual([
      `${HOOK_FILE.path}: indexes COMMON_I18N`,
    ]);
    const bound = { path: DICT_FILE.path, source: "import { COMMON_I18N } from '../../lib/i18n-common'; const DICT: Record<string, Record<string, string>> = {}; export const t = createDictionaryTranslator({ featureDictionary: DICT }, { commonDictionary: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([common, bound])).toEqual([]);
    const factoryBound = { path: DICT_FILE.path, source: "import { COMMON_I18N } from '../../lib/i18n-common'; export const { t } = createFormsDictionary({ commonDictionary: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([common, factoryBound])).toEqual([]);
    for (const leak of [
      "createFormsDictionary({ other: COMMON_I18N })",
      "lookupDictionary({ commonDictionary: COMMON_I18N })",
    ]) {
      const factoryLeak = { path: DICT_FILE.path, source: `import { COMMON_I18N } from '../../lib/i18n-common'; export const x = ${leak};` };
      expect(findInlineDictionaryLookups([common, factoryLeak])).toEqual([`${DICT_FILE.path}: references COMMON_I18N`]);
    }
  });

  it("permits COMMON_I18N as the required commonDictionary of a K4 feature dictionary factory, nowhere else", () => {
    const common = { path: "lib/i18n-common.ts", source: "export const COMMON_I18N: Record<string, Record<string, string>> = {};" };
    const bound = { path: DICT_FILE.path, source: "import { COMMON_I18N } from '../../lib/i18n-common'; export const t = createMembersTranslator({ commonDictionary: COMMON_I18N }, { hostCopy: {} });" };
    expect(findInlineDictionaryLookups([common, bound])).toEqual([]);
    const wrongKey = { path: DICT_FILE.path, source: "import { COMMON_I18N } from '../../lib/i18n-common'; export const t = createMembersTranslator({ hostCopy: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([common, wrongKey])).toEqual([`${DICT_FILE.path}: references COMMON_I18N`]);
    const unknownFactory = { path: DICT_FILE.path, source: "import { COMMON_I18N } from '../../lib/i18n-common'; export const t = createAnything({ commonDictionary: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([common, unknownFactory])).toEqual([`${DICT_FILE.path}: references COMMON_I18N`]);
    const factory = { path: "lib/i18n-common.ts", source: "export const COMMON_I18N: Record<string, Record<string, string>> = {}; export const { t } = createPluginsDictionary({ commonDictionary: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([factory])).toEqual([]);
    const strayFactory = { path: HOOK_FILE.path, source: "import { COMMON_I18N } from '../../../lib/i18n-common'; const x = lookupWords({ commonDictionary: COMMON_I18N });" };
    expect(findInlineDictionaryLookups([common, strayFactory])).toEqual([`${HOOK_FILE.path}: references COMMON_I18N`]);
  });
});

describe("apps/admin/src: no inline dictionary lookup bypasses COMMON_I18N", () => {
  it("every locale dictionary is consumed only through its own translator", () => {
    const files = sourceFiles(SRC).map((full) => ({
      path: path.relative(SRC, full).split(path.sep).join("/"),
      source: readFileSync(full, "utf8"),
    }));
    // Check that discovery reaches the admin's locale code, including consumers of dictionaries
    // moved into Jini. Both local declarations and Jini i18n imports identify files in that scope.
    const localeFiles = files.filter(({ source }) =>
      Array.from(source.matchAll(DECLARATION)).length > 0 ||
      /\bfrom ["']@jini-ai\/[^"']*(?:i18n|dictionary)[^"']*["']/.test(source));
    expect(localeFiles.length).toBeGreaterThan(25);
    expect(findInlineDictionaryLookups(files)).toEqual([]);
  }, 30_000); // Whole-admin AST scan competes with the other suites in the coordinator's batch.
});
