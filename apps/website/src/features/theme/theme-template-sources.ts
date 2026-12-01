import { resolveThemeLayout } from "@jini-ai/cms/themes/layout";
import { type TemplateNode, type ThemeManifest, type ThemeTier } from "./render-contract.js";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { lintHandlebarsTemplate } from "./handlebars-allowlist.js";
import { lintLiquidTemplate } from "./liquid-allowlist.js";
import { readJson } from "./theme-manifest-fields.js";


/** Which of the three template source families a `templates/` (or v2 `render/pages/`) directory
 * entry belongs to, by extension — `"unknown"` for anything {@link loadTemplateSources} ignores
 * (same as the original silent no-op for a non-matching file). */
function classifyTemplateFile({ file }: { file: string }, _optional = {}): "json" | "liquid" | "handlebars" | "unknown" {
  if (file.endsWith(".json")) return "json";
  if (file.endsWith(".liquid")) return "liquid";
  if (file.endsWith(".hbs") || file.endsWith(".handlebars")) return "handlebars";
  return "unknown";
}

/** Declarative tier: one block-tree template per `.json` file. */
function loadJsonTemplateFile({ templatesDir, templatesDirName, file, target }: { templatesDir: string; templatesDirName: string; file: string; target: { templates: Record<string, TemplateNode>; errors: string[] } }, _optional = {}): void {
  const templateId = file.slice(0, -".json".length);
  try {
    target.templates[templateId] = readJson({ path: join(templatesDir, file) });
  } catch (err) {
    target.errors.push(`${templatesDirName}/${file}: ${(err as Error).message}`);
  }
}

/** Lint each text source before registration; each language keeps its own safety allowlist.
 * Both Handlebars suffixes share an id; directory order still determines the last successful source. */
function loadTextTemplateFile(
  { templatesDir, templatesDirName, file, suffix, target, errors, lint }: {
    templatesDir: string; templatesDirName: string; file: string; suffix: string;
    target: Record<string, string>; errors: string[]; lint: typeof lintLiquidTemplate;
  },
  _optional: Record<string, never> = {}
): void {
  const source = readFileSync(join(templatesDir, file), "utf8");
  const violations = lint({ source });
  if (violations.length > 0) errors.push(`${templatesDirName}/${file}: ${violations.join("; ")}`);
  else target[file.slice(0, -suffix.length)] = source;
}

/**
 * Scan the theme's route-map directory (v1: theme-root `templates/`; v2: `render/pages/` —
 * theme-authoring-guide-v2.md §3, same folder name static pages use, only the naming convention
 * changes) and dispatch each file to its extension's loader. A missing directory is not an error
 * here — the required-template check ({@link validateRequiredTemplates}) is what turns "no home/
 * entry template" into one, the same REQ-10 fault-isolation split {@link loadStaticTierAssets}
 * already draws between "nothing found" and "what's required".
 */
export function loadTemplateSources({ themeDir, manifest }: { themeDir: string; manifest: ThemeManifest }, _optional = {}): {
  templatesDirName: string;
  templates: Record<string, TemplateNode>;
  liquidTemplates: Record<string, string>;
  handlebarsTemplates: Record<string, string>;
  errors: string[];
} {
  // v1: non-static tiers keep their route map at theme-root `templates/`. v2 unifies every tier's
  // route map under `render/pages/` — only the naming convention changes, the per-extension
  // dispatch below (json/liquid/hbs) stays identical either way.
  const templatesDirName = manifest.apiVersion === 2 ? resolveThemeLayout({}, { apiVersion: manifest.apiVersion }).pagesDir : "templates";
  const templatesDir = join(themeDir, templatesDirName);
  const templates: Record<string, TemplateNode> = {};
  const liquidTemplates: Record<string, string> = {};
  const handlebarsTemplates: Record<string, string> = {};
  const errors: string[] = [];

  if (!existsSync(templatesDir)) {
    return { templatesDirName, templates, liquidTemplates, handlebarsTemplates, errors };
  }

  for (const file of readdirSync(templatesDir)) {
    const kind = classifyTemplateFile({ file });
    if (kind === "json") {
      loadJsonTemplateFile({ templatesDir, templatesDirName, file, target: { templates, errors } });
    } else if (kind === "liquid") {
      loadTextTemplateFile({ templatesDir, templatesDirName, file, suffix: ".liquid", target: liquidTemplates, errors, lint: lintLiquidTemplate });
    } else if (kind === "handlebars") {
      loadTextTemplateFile({ templatesDir, templatesDirName, file, suffix: file.endsWith(".hbs") ? ".hbs" : ".handlebars", target: handlebarsTemplates, errors, lint: lintHandlebarsTemplate });
    }
  }

  return { templatesDirName, templates, liquidTemplates, handlebarsTemplates, errors };
}

/** Which template-id map is authoritative for a tier's required home/entry check, and the file
 * extension its error messages should name — templated themes ship `.liquid`, handlebars themes
 * ship `.hbs`, every other (non-static) tier ships plain `.json`. */
function requiredTemplatesForTier({ tier, templates, liquidTemplates, handlebarsTemplates }: { tier: ThemeTier; templates: Readonly<Record<string, TemplateNode>>; liquidTemplates: Readonly<Record<string, string>>; handlebarsTemplates: Readonly<Record<string, string>> }, _optional = {}): { ext: string; required: Readonly<Record<string, unknown>> } {
  if (tier === "templated") return { ext: "liquid", required: liquidTemplates };
  if (tier === "handlebars") return { ext: "hbs", required: handlebarsTemplates };
  return { ext: "json", required: templates };
}

/**
 * REQ-01: a theme's required template minimum is home + entry (the base). C3: post/page are
 * optional specializations that fall through to entry (REQ-03). A static theme has no separate
 * route-map folder at all — its required-file check is {@link loadStaticTierAssets}'s job, not
 * this one's.
 */
export function validateRequiredTemplates({ manifest, templatesDirName, templates, liquidTemplates, handlebarsTemplates }: { manifest: ThemeManifest; templatesDirName: string; templates: Readonly<Record<string, TemplateNode>>; liquidTemplates: Readonly<Record<string, string>>; handlebarsTemplates: Readonly<Record<string, string>> }, _optional = {}): string[] {
  if (manifest.tier === "static") return [];
  const { ext, required } = requiredTemplatesForTier({ tier: manifest.tier, templates, liquidTemplates, handlebarsTemplates });
  const errors: string[] = [];
  if (!required.home) errors.push(`${templatesDirName}/home.${ext} is required`);
  if (!required.entry) errors.push(`${templatesDirName}/entry.${ext} is required`);
  return errors;
}
