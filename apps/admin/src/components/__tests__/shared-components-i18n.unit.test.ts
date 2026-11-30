import { describe, expect, it } from "vitest";
import { SHARED_COMPONENTS_DICT } from "@jini-ai/admin/shell/components/shared-components-i18n";
import { COMMON_I18N } from "../../lib/i18n-common";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";

/**
 * @file `SHARED_COMPONENTS_DICT` cross-locale coverage, mirroring `features/trash/trash-i18n.unit
 * .test.ts`'s parity idiom: identical key sets across every locale block, no empty values, no key
 * that only re-states a `COMMON_I18N` entry, and — this file's own addition, since this dictionary
 * grows incrementally across several commits (Batch D2's commit list) — every key the currently
 * wired call sites actually call `t()`/`interpolate()` with, so "added to source, added to zero
 * locales" (the exact regression `media-i18n.unit.test.ts` guards against) fails here instead of
 * silently rendering English to every other locale.
 *
 * Call sites so far: `Select.tsx` and `WidgetPickerDialog.tsx`/`WidgetPickerDialog.hooks.tsx`
 * (incl. `useWidgetAddControl`), plus this commit's `WidgetConfigFields.tsx` (all five per-type
 * sub-forms, wired at both of its callers — `WidgetPickerDialog.tsx`'s "create new" form and
 * `WidgetInstanceEditor.tsx`). Later Batch D2 commits extend `CALL_SITE_KEYS` as they wire
 * `MediaPickerDialog` and `EmbedInsertControl`.
 */
const SCRIPT_KINDS: Record<string, ts.ScriptKind> = { ".tsx": ts.ScriptKind.TSX, ".ts": ts.ScriptKind.TS, ".js": ts.ScriptKind.JS };
const scriptKind = (file: string): ts.ScriptKind => SCRIPT_KINDS[path.extname(file)] ?? ts.ScriptKind.TS;

describe("SHARED_COMPONENTS_DICT: cross-locale key parity", () => {
  const locales = Object.keys(SHARED_COMPONENTS_DICT);

  it("has at least one locale", () => {
    expect(locales.length).toBeGreaterThan(0);
  });

  it("ships the exact same key set across every locale block", () => {
    const [firstLocale, ...rest] = locales;
    const referenceKeys = Object.keys(SHARED_COMPONENTS_DICT[firstLocale]).sort();
    for (const locale of rest) {
      expect(Object.keys(SHARED_COMPONENTS_DICT[locale]).sort(), `locale ${locale} key set`).toEqual(referenceKeys);
    }
  });

  it("has a non-empty translation for every key in every locale", () => {
    // Cognates, established technical terms, and URL syntax can legitimately equal English.
    const identical: Record<string, string[]> = {
      "Widget…": ["es", "id", "de", "pt-BR", "hu", "fr", "it"],
      spam: ["es", "id", "pt-BR", "pl", "fr", "it"], Platform: ["id", "hu", "tr"],
      Filter: ["id", "de"], Menu: ["id", "pt-BR", "pl", "fr", "it"], Media: ["id", "pl", "it"],
      valid: ["id"], Text: ["de"], "Link {n}": ["de", "pt-BR", "pl", "it"],
      Layout: ["de", "pt-BR", "it"], site: ["pt-BR", "fr", "tr"], Collection: ["fr"], exact: ["fr"], Form: ["tr"],
    };
    for (const locale of locales) {
      for (const [key, value] of Object.entries(SHARED_COMPONENTS_DICT[locale])) {
        expect(value.length, `${locale} value for ${JSON.stringify(key)} should not be empty`).toBeGreaterThan(0);
        if (["URL", "https://…"].includes(key) || identical[key]?.includes(locale)) continue;
        expect(value, `${locale} must translate ${JSON.stringify(key)}`).not.toBe(key);
      }
    }
  });

  it("covers the same 21 locales the rest of this app's feature dictionaries ship", () => {
    const EXPECTED_LOCALES = [
      "ar", "bn", "de", "es", "fa", "fr", "hi", "hu", "id", "it",
      "ja", "ko", "pl", "pt-BR", "ru", "th", "tr", "uk", "ur", "zh-CN", "zh-TW",
    ];
    expect(locales.sort()).toEqual(EXPECTED_LOCALES.sort());
  });

  it("does not duplicate a COMMON_I18N entry (that would create two places to update and let them drift)", () => {
    for (const locale of locales) {
      const commonKeys = new Set(Object.keys(COMMON_I18N[locale] ?? {}));
      for (const key of Object.keys(SHARED_COMPONENTS_DICT[locale])) {
        expect(commonKeys.has(key), `SHARED_COMPONENTS_DICT.${locale} redundantly carries COMMON_I18N key ${JSON.stringify(key)}`).toBe(false);
      }
    }
  });

  // Spot-check every key the currently-wired call sites actually call t()/interpolate() with.
  const CALL_SITE_KEYS = [
    // lib/shell-notices-wiring.tsx (TovuAdminFailureNotice): incident dismissal remains translated before sign-in.
    "Dismiss error",
    // SecretInput.tsx (`secretToggleLabels`): the eye toggle's accessible name.
    "Show {label}",
    "Hide {label}",
    "Aspect ratio",
    "Choose images",
    "Choose images from the media library to fill this gallery.",
    "Alt text",
    "Caption",
    "Move up",
    "Move down",
    "Choose gallery images",
    "Add selected images",
    "Gallery",

    // Select.tsx
    "Search options",
    "Search…",
    "No matches",
    "Select…",
    // WidgetPickerDialog.tsx / WidgetAddControl
    "Place a {typeLabel} widget",
    "Use existing",
    "Existing {typeLabel} widgets",
    "Choose a widget…",
    "Use this widget",
    "Create new",
    "Create and place",
    "Widget type",
    // WidgetPickerDialog.hooks.tsx (useExistingInstances / useWidgetPickerDialog / useWidgetAddControl)
    "failed to load existing widgets",
    "Choose an existing widget to use.",
    "Title is required.",
    "failed to create widget",
    "failed to place widget",
    'Widget "{title}" was created but not placed ({detail}). Choose it under Use existing to try again.',
    // WidgetConfigFields.tsx (all five per-type sub-forms)
    "Text",
    "Social links",
    "Link {n}",
    "Platform",
    "e.g. a project link",
    "URL",
    "https://…",
    "Remove",
    "Add link",
    "Max items",
    "Collection",
    "All collections",
    "failed to load collections",
    "Sort",
    "Default (recently updated)",
    "Newest first",
    "Oldest first",
    "Title (A–Z)",
    "{field} (ascending)",
    "{field} (descending)",
    "Layout",
    "Default (cards)",
    "Cards",
    "List",
    "Columns",
    "Fields to show",
    "Filter",
    "No filter",
    "Filter value",
    "Value",
    "Category term id (optional)",
    "failed to load menus",
    "Loading menus…",
    "Menu",
    "Choose a menu…",
    "failed to load forms",
    "Loading forms…",
    "Form",
    "Choose a form…",
    "Success message (optional)",
    // MediaPickerDialog.tsx / MediaPickerDialog.hooks.tsx
    "Choose an image",
    "Loading media…",
    "failed to load media",
    "No media uploaded yet. Upload an asset from the {link} screen first.",
    "Media",
    // AdminByokKeyPanel.tsx
    "We found a saved key in this browser — save it to your account? It will be encrypted and stored on the server, and this browser's copy will be cleared once that succeeds. Declining leaves it exactly as it is; nothing is sent or cleared unless you confirm.",
    "Save to my account",
    "Not now",
    "Save key",
    "Save settings",
    // EmbedInsertControl.tsx
    "Insert",
    "Widget…",
    "Insert media, a form, a menu, or a widget",
    "Embed",
    // MediaContentEditor.tsx / PlacementContentFields.tsx
    "Preview",
    "Loading preview…",
    "Preview unavailable.",
    "Widget content",
    "Raw HTML",
    "Single",
    "Grid",
    "Carousel",
    "Masonry",
    "e.g. 1, 4/3, 16/9",
    "Choose from library",
    "Add by slug",
    "Add",
    "Media slug",
    "Type a media slug.",
    "Slugs can't contain spaces or slashes.",
    "Already in this list.",
    "Up to {max} items.",
    "No media with the slug \"{slug}\".",
    "Not in the media library",
    "No media yet. Choose from the library or add one by slug.",
    "Video file",
    "Audio file",
    "CSS class",
    "HTML attributes",
    "data-*, aria-*, class, id, style. Unsafe ones are dropped.",
    "Attribute name",
    "Attribute value",
    "Add attribute",
    "Dropped when rendered",
    "Insert media…",
    "Use {{media:slug}} for a file's URL, or data-media-slug=\"slug\" on img, video, audio or source to fill in src, alt and size.",
    "HTML source",
    "HTML is longer than {max} characters and won't save.",
    "Saving keeps only this tab. The other tab's content will be dropped.",
    "Choose media",
    "Add selected",
    "Content for this spot",
    "Use the widget's content",
    "Custom for this post",
    // status-labels.ts
    "published",
    "draft",
    "active",
    "trashed",
    "pending",
    "approved",
    "spam",
    "trash",
    "owner",
    "recipient",
    "recipients",
    "built-in",
    "site",
    "tier-1",
    "tier-2",
    "tier-3",
    "valid",
    "invalid",
    "success",
    "disabled",
    "exact",
    "prefix",
    "wildcard",
    "manual",
    "auto_slug_change",
    "import",
    "paused",
    "delivering",
    "delivered",
    "failed",
    "dead",
    "canceled",
  ];

  it("covers every copy string this commit's wired call sites call t() with, in every locale", () => {
    for (const locale of locales) {
      for (const key of CALL_SITE_KEYS) {
        // Not `t()`: it falls back to the key itself, so it is truthy for a missing entry too.
        const value = SHARED_COMPONENTS_DICT[locale][key] ?? COMMON_I18N[locale]?.[key];
        expect(value, `locale ${locale}, key ${JSON.stringify(key)}`).toBeTruthy();
      }
    }
  });

  it("the call-site key list itself has no accidental duplicates or typos vs. the dictionary", () => {
    const commonKeys = new Set(Object.keys(COMMON_I18N[locales[0]]));
    const referenceKeys = Object.keys(SHARED_COMPONENTS_DICT[locales[0]]).sort();
    expect(CALL_SITE_KEYS.filter((key) => !commonKeys.has(key)).sort()).toEqual(referenceKeys);
  });

  it("covers literal t() keys read from the components and hooks that use this dictionary", () => {
    const used = new Set<string>();
    // The picker/placement components moved to `@jini-ai/cms` and only thin host bindings remain
    // here, so the scan also reads the installed package's compiled call sites.
    const cmsModule = (specifier: string) => path.dirname(createRequire(import.meta.url).resolve(`@jini-ai/cms/react/${specifier}`));
    const dirs = [
      ...["Select", "WidgetPickerDialog", "WidgetConfigFields", "MediaPickerDialog", "EmbedInsertControl"].map((directory) => path.resolve(__dirname, "..", directory)),
      cmsModule("widgets/WidgetPickerDialog/WidgetPickerDialog"), cmsModule("widgets/WidgetConfigFields/WidgetConfigFields"),
      cmsModule("widgets/EmbedInsertControl/EmbedInsertControl"), cmsModule("media/MediaPickerDialog/MediaPickerDialog"),
    ];
    for (const dir of dirs) {
      for (const file of readdirSync(dir).filter((name) => /\.(tsx?|js)$/.test(name) && !name.endsWith(".d.ts"))) {
        const source = ts.createSourceFile(file, readFileSync(path.join(dir, file), "utf8"), ts.ScriptTarget.Latest, true, scriptKind(file));
        const visit = (node: ts.Node) => {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t"
            && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) used.add(node.arguments[0].text);
          ts.forEachChild(node, visit);
        };
        visit(source);
      }
    }
    expect(used).toContain("Place a {typeLabel} widget");
    expect(used).toContain('Widget "{title}" was created but not placed ({detail}). Choose it under Use existing to try again.');
    for (const locale of locales) {
      expect([...used].filter((key) => !(SHARED_COMPONENTS_DICT[locale][key] ?? COMMON_I18N[locale]?.[key])), locale).toEqual([]);
    }
  });
});
