import { MEDIA_JSON_UPLOAD_MAX_BYTES } from "@tovu/contracts/upload-limits";
import { t as translateMediaCopy } from "../media-i18n";
import { useFetchMutation, useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { readFileAsBase64 } from "@jini-ai/admin/screens/media/rules";
import { sizeRefusalFromError } from "../upload-size-copy";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { useMediaTabs } from "@jini-ai/admin/screens/media/hooks/use-media-tabs.hooks";
import { useWiredMediaPreview } from "@/features/media/hooks/use-media-preview.hooks";
import { useWiredEditMediaPanel } from "@/features/media/hooks/use-edit-media-panel.hooks";
import { useEditMediaModal } from "@jini-ai/admin/screens/media/hooks/use-edit-media-modal.hooks";
import { useAdminKitValues } from "@jini-ai/admin/react/kit";
import { useMediaCardMetadata } from "@jini-ai/admin/screens/media/hooks/use-media-card-metadata.hooks";
import { useMediaCardDetails } from "@jini-ai/admin/screens/media/hooks/use-media-card-details.hooks";
import { useMediaGridSize } from "@jini-ai/admin/screens/media/hooks/use-media-grid-size.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useMediaItemLink } from "@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { fireEvent, render, screen } from "@/__tests__/render-with-jini-kits";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { COMMON_I18N } from "@/lib/i18n-common";
import { MEDIA_DICT, t, UPLOAD_SIZE_PRODUCT_ENTRIES, VIDEO_CONVERSION_NOTICE_KEY } from "../media-i18n";
import { FILE_TOO_LARGE_COPY } from "../upload-size-copy";
import { MEDIA_ORDER_OPTIONS } from "@jini-ai/admin/screens/media/rules";
import { Media } from "@jini-ai/admin/screens/media/Media";
import { MEDIA_PROPS } from "@/media-panel";
import { useMedia } from "@jini-ai/admin/screens/media/hooks/use-media.hooks";
import { useGridPages } from "@jini-ai/cms/react/media/hooks/use-grid-pages.hooks";
import { useMediaWrites } from "@jini-ai/cms/react/media/hooks/use-media-writes.hooks";
import { createFakeMediaPort } from "../hooks/media-dependencies.hooks";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useWiredMediaProviderCatalog } from "@/features/media/hooks/media-dependencies.hooks";

const requiredMediaHooks = {
  ...MEDIA_PROPS.hooks,
  useMediaTabsHook: useMediaTabs,
  useMediaPreviewHook: useWiredMediaPreview,
  useEditMediaPanelHook: useWiredEditMediaPanel,
  useEditMediaModalHook: useEditMediaModal,
  useAdminKitValuesHook: useAdminKitValues,
  useMediaCardMetadataHook: useMediaCardMetadata,
  useMediaCardDetailsHook: useMediaCardDetails,
  useMediaGridSizeHook: useMediaGridSize,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useMediaItemLinkHook: useMediaItemLink, useMediaProviderCatalogHook: useWiredMediaProviderCatalog,
};

afterEach(() => vi.restoreAllMocks());

const MEDIA_SOURCE_FILES = [
  "Media.tsx",
  "MediaPageShell.tsx",
  "MediaPreview.tsx",
  "MediaCards.tsx",
  "MediaEditPanel.tsx",
  "MediaEditFields.tsx",
  "MediaEditChildren.tsx",
  "MediaToolbar.tsx",
  "MediaLightbox.tsx",
  "MediaPurgeDialog.tsx",
  "MediaGridOrEmpty.tsx",
  "MediaLibraryPanel.tsx",
];

/**
 * One Media screen module as the installed `@jini-ai/admin` ships it: compiled `.js` (the package
 * carries no `.tsx` sources), so a JSX attribute appears as a property of a `_jsx`/`_jsxs` props
 * object. Resolved through the package's own export map, not a hard-coded `node_modules` path.
 */
const MEDIA_SCREEN_DIR = dirname(createRequire(import.meta.url).resolve("@jini-ai/admin/screens/media/Media"));
function mediaScreenSource(filename: string): ts.SourceFile {
  const compiled = filename.replace(/\.tsx?$/, ".js");
  return ts.createSourceFile(compiled, readFileSync(resolve(MEDIA_SCREEN_DIR, compiled), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}

/** An accessible-copy prop (`aria-label`, `title`, `placeholder`, `alt`) handed to a compiled JSX call. */
function accessibleJsxProp(node: ts.Node, source: ts.SourceFile): ts.Expression | undefined {
  if (!ts.isPropertyAssignment(node) || !ts.isObjectLiteralExpression(node.parent)) return undefined;
  const call = node.parent.parent;
  if (!call || !ts.isCallExpression(call) || !/^_?jsxs?$/.test(call.expression.getText(source))) return undefined;
  const name = ts.isStringLiteral(node.name) || ts.isIdentifier(node.name) ? node.name.text : "";
  return ["aria-label", "title", "placeholder", "alt"].includes(name) ? node.initializer : undefined;
}

const COPY_KEYS = ['Edit "{title}"', 'View "{title}" larger', "native", "failed to read file"];

describe("Media copy reaches the active locale", () => {
  it("registers every newly required key in all 21 locales without English placeholders", () => {
    expect(Object.keys(MEDIA_DICT)).toHaveLength(21);
    for (const [locale, dictionary] of Object.entries(MEDIA_DICT)) {
      for (const key of COPY_KEYS) {
        expect(dictionary[key], `${locale}: ${key}`).toBeTruthy();
        expect(dictionary[key], `${locale}: ${key}`).not.toBe(key);
      }
    }
  });

  // Guard the class: accessible attributes must translate authored copy, including templates.
  it("has no untranslated literal copy in Media's accessible labels or placeholders", () => {
    const bypasses: string[] = [];
    let scanned = 0;
    for (const filename of MEDIA_SOURCE_FILES) {
      const source = mediaScreenSource(filename);
      function visit(node: ts.Node) {
        const expression = accessibleJsxProp(node, source);
        if (expression) {
          scanned += 1;
          if (ts.isStringLiteralLike(expression) && expression.text.trim()) bypasses.push(node.getText(source));
          if (ts.isTemplateExpression(expression)) {
            const fragments = [expression.head.text, ...expression.templateSpans.map(span => span.literal.text)];
            if (fragments.some(fragment => /[a-zA-Z]/.test(fragment))) bypasses.push(node.getText(source));
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    // The scan must actually reach the compiled props, or an empty list proves nothing.
    expect(scanned).toBeGreaterThan(10);
    expect(bypasses).toEqual([]);
  });

  for (const copy of [
    { locale: "es", edit: 'Editar "Sunset $&"', expand: 'Ver "Sunset $&" más grande', native: "tamaño original", read: "no se pudo leer el archivo", upload: "no se pudo subir" },
    { locale: "ja", edit: '「Sunset $&」を編集', expand: '「Sunset $&」を拡大表示', native: "元のサイズ", read: "ファイルを読み込めませんでした", upload: "アップロードに失敗しました" },
  ]) {
    async function renderLocalizedMedia() {
      const port = createFakeMediaPort();
      await port.uploadMedia({ filename: "Sunset $&", contentType: "image/png", dataBase64: "aGk=" });
      const translate = (key: string) => t({ locale: copy.locale, key });
      render(createElement(FetchQueryProvider, {}, createElement(Media, { ...MEDIA_PROPS, hooks: { ...requiredMediaHooks,
        useMediaHook: ({ tab, itemId }) => useMedia({ port, hooks: { useGridPages, useMediaWrites, useFetchMutation, useFetchQuery, useInvalidate, useContentRefreshSubscription }, deps: { maxJsonUploadBytes: MEDIA_JSON_UPLOAD_MAX_BYTES, readFileAsBase64, translate: translateMediaCopy, describeApiError, sizeRefusalFromError }, tab, itemId, locale: copy.locale, t: translate }),
      } })));
      return { port, translate };
    }

    it(`${copy.locale}: translates preview actions and the sizing fields reached from Edit`, async () => {
      await renderLocalizedMedia();
      expect(await screen.findByRole("button", { name: copy.expand })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: copy.edit }));
      expect(await screen.findAllByPlaceholderText(copy.native)).toHaveLength(2);
    });

    it.each([null, new DOMException("The selected file is no longer readable", "NotReadableError")])(`${copy.locale}: localizes file-read failures without starting an upload (%s)`, async (readFailure) => {
      const { port, translate } = await renderLocalizedMedia();
      const upload = vi.spyOn(port, "uploadMedia");
      vi.spyOn(FileReader.prototype, "error", "get").mockReturnValue(readFailure);
      vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
        // A missing DOMException exercises the local fallback before any HTTP mutation.
        this.onerror?.(new ProgressEvent("error") as ProgressEvent<FileReader>);
      });
      fireEvent.click(await screen.findByRole("button", { name: translate("Upload image or video") }));
      fireEvent.change(screen.getByLabelText(translate("File to upload")), { target: { files: [new File(["broken"], "broken.png", { type: "image/png" })] } });
      fireEvent.click(screen.getByRole("button", { name: translate("Upload") }));
      // jsdom's DOMException follows describeApiError's existing non-Error fallback contract.
      expect(await screen.findByRole("alert")).toHaveTextContent(readFailure ? copy.upload : copy.read);
      expect(upload).not.toHaveBeenCalled();
    });

    it(`${copy.locale}: preserves an upload service's specific server diagnostic`, async () => {
      const { port, translate } = await renderLocalizedMedia();
      vi.spyOn(port, "uploadMedia").mockRejectedValueOnce(new ApiError({ message: "Storage quota reached", status: 507 }));
      fireEvent.click(await screen.findByRole("button", { name: translate("Upload image or video") }));
      fireEvent.change(screen.getByLabelText(translate("File to upload")), { target: { files: [new File(["pixel"], "photo.png", { type: "image/png" })] } });
      fireEvent.click(screen.getByRole("button", { name: translate("Upload") }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Storage quota reached");
    });
  }
});

/**
 * @file `MEDIA_DICT` cross-locale coverage — the exact gap a live audit caught 2026-09-07: `Media.tsx`
 * gained a new copy string ("Uploaded videos appear here once you add them.") when the Videos tab's
 * empty state was fixed to no longer claim video wasn't supported, but the string was added to
 * `Media.tsx` only — none of the 21 locale blocks in `media-i18n.ts` got a translation for it. Per
 * this file's own header, `rules.ts`'s `t` is `MEDIA_DICT[locale]?.[key] ?? key`: a missing entry
 * doesn't error, it silently renders the raw English string to a non-English locale. That silence is
 * exactly why this needs a standing test, not a one-time fix — mirrors
 * `lib/__tests__/i18n-common.unit.test.ts`'s cross-locale parity idiom (same two assertions: identical
 * key sets, no empty values), applied to this feature's own dictionary instead of the shared one.
 *
 * Per that file's own comment, new keys/locales are NOT asserted individually here — this test keeps
 * verifying structure so it stays correct as `MEDIA_DICT` grows, rather than becoming a second place
 * (besides `Media.tsx` itself) that must be remembered for every future copy string.
 */
describe("MEDIA_DICT: cross-locale key parity", () => {
  const locales = Object.keys(MEDIA_DICT);

  it("has at least one locale", () => {
    expect(locales.length).toBeGreaterThan(0);
  });

  it("ships the exact same key set across every locale block", () => {
    const [firstLocale, ...rest] = locales;
    const referenceKeys = Object.keys(MEDIA_DICT[firstLocale]).sort();
    for (const locale of rest) {
      expect(Object.keys(MEDIA_DICT[locale]).sort(), `locale ${locale} key set`).toEqual(referenceKeys);
    }
  });

  it("has a non-empty translation for every key in every locale", () => {
    for (const locale of locales) {
      for (const [key, value] of Object.entries(MEDIA_DICT[locale])) {
        expect(value.length, `${locale} value for ${JSON.stringify(key)} should not be empty`).toBeGreaterThan(0);
      }
    }
  });

  // The specific regression: key-set parity alone would NOT have caught this bug (the key was
  // missing from every locale equally, so all 21 blocks agreed with each other) — only checking that
  // every key `Media.tsx` actually calls `t(...)` with is present catches "added to source, added to
  // zero locales."
  it("covers every copy string Media.tsx's MediaTypeEmptyState/Media screen call t() with (spot check: the video empty-state copy this audit found missing)", () => {
    for (const locale of locales) {
      expect(MEDIA_DICT[locale]["Uploaded videos appear here once you add them."], `locale ${locale}`).toBeTruthy();
    }
  });

  it("translates every literal t() key in Media.tsx and rules.ts, plus the order-option labels, in every locale", () => {
    const keys = new Set(MEDIA_ORDER_OPTIONS.map((option) => option.label));
    for (const filename of [...MEDIA_SOURCE_FILES, "rules.ts"]) {
      const source = mediaScreenSource(filename);
      function visit(node: ts.Node) {
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const isTranslator = (ts.isIdentifier(callee) && callee.text === "t")
            || (ts.isPropertyAccessExpression(callee) && callee.name.text === "t");
          const [key] = node.arguments;
          if (isTranslator && key && ts.isStringLiteralLike(key)) keys.add(key.text);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(keys.has("Uploaded videos appear here once you add them.")).toBe(true);
    for (const locale of locales) {
      for (const key of keys) {
        expect(MEDIA_DICT[locale][key] ?? COMMON_I18N[locale]?.[key], `${locale} translation for ${JSON.stringify(key)}`).toBeTruthy();
      }
    }
  });
});

/**
 * S-I18N fallback fix (same shape as `widgets`/`forms`/`collections`/`taxonomy`, see those
 * dictionaries' own `t() falls back to COMMON_I18N` tests): `media-i18n.ts`'s `t` was a bare
 * `MEDIA_DICT[locale]?.[key] ?? key` with no shared-dictionary fallback. Every key `Media.tsx`
 * currently calls `t()` with happens to already be duplicated into `MEDIA_DICT` for all 21 locales
 * (confirmed by the parity test above), so this dictionary's OWN copy never rendered raw English —
 * but the exported `t`/`translate` is also called directly by `rules.ts` and `use-media.hooks.ts`
 * for any future key, and a generic `COMMON_I18N` word this dictionary doesn't carry (it never
 * needed to, since it duplicates Save/Cancel/Delete permanently locally) still fell straight to
 * English instead of the shared translation.
 */
describe("MEDIA_DICT: t() falls back to COMMON_I18N", () => {
  it("translates 'Kind' in German even though MEDIA_DICT.de never carries it", () => {
    expect(MEDIA_DICT.de.Kind).toBeUndefined();
    expect(t({ locale: "de", key: "Kind" })).toBe(COMMON_I18N.de.Kind);
  });
});

describe("MEDIA_DICT: remote image import copy", () => {
  // The dialog itself lives in `@jini-ai/cms/react/media`; the host owns the locale data it is handed as `t`.
  it("ships import copy in every feature locale", () => {
    for (const dictionary of Object.values(MEDIA_DICT)) {
      for (const key of ["Remote image URL", "Imported image alt text (optional)", "Import from URL", "Importing…", "Could not import media.", "Import", "Enter an https:// image URL."]) {
        expect(dictionary[key]).toBeTruthy();
      }
    }
  });
});

it("shares only the upload refusal with Library and retains all Media product copy", () => {
  expect(Object.keys(UPLOAD_SIZE_PRODUCT_ENTRIES).sort()).toEqual(Object.keys(COMMON_I18N).sort());
  for (const [locale, entries] of Object.entries(UPLOAD_SIZE_PRODUCT_ENTRIES)) {
    expect(Object.keys(entries), locale).toEqual([FILE_TOO_LARGE_COPY]);
    expect(entries[FILE_TOO_LARGE_COPY]?.trim(), locale).not.toBe("");
    expect(entries[FILE_TOO_LARGE_COPY], locale).not.toBe(FILE_TOO_LARGE_COPY);
    expect(t({ locale, key: FILE_TOO_LARGE_COPY }), locale).toBe(entries[FILE_TOO_LARGE_COPY]);
  }
  expect(t({ locale: "de", key: FILE_TOO_LARGE_COPY })).toBe("Diese Datei ist größer als 50 MB. Wähle eine kleinere Datei oder bitte den Assistenten, sie umzuwandeln.");
  expect(t({ locale: "de", key: "Load more" })).toBe("Mehr laden");
  expect(t({ locale: "de", key: VIDEO_CONVERSION_NOTICE_KEY })).toBe("Das Video wurde wie hochgeladen gespeichert. Eine im Web abspielbare Kopie konnte nicht erstellt werden.");
});
