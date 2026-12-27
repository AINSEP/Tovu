import { t as postT } from "../../posts/posts-i18n";
import { useAdminDetailPanel, recordPaths } from "@/lib/admin-detail-panel.hooks";
import { useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  useCollectionEntryEditor,
  type CollectionEntryEditorController as JiniCollectionEntryEditorController,
  type CollectionEntryEditorDependencies,
} from "@jini-ai/admin/screens/collections/hooks/use-collection-entry-editor.hooks";
import { VERSION_CONFLICT_MESSAGE } from "@jini-ai/admin/shell/lib/version-conflict";
import TextAlign from "@tiptap/extension-text-align";
import { Placeholder } from "@tiptap/extensions";
import { CONTENT_BODY_EXTENSIONS } from "@/lib/content-body-extensions";
import { navigate as defaultNavigate } from "@jini-ai/admin/shell/lib/router";
import { slugRedirectPath } from "@jini-ai/admin/shell/lib/slug-redirect-path";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { collectionEntryEditorText, entryLifecycleFailureMessage } from "../collections-i18n";
import { collectionsHostKit, defaultCollectionEntryEditorPort } from "../collections-host-ports";

/**
 * @file This host's binding of `@jini-ai/admin`'s `useCollectionEntryEditor`: the real entry-editor
 * port, `lib/router`'s `navigate`, a `COLLECTIONS_DICT`-bound translator, the collections host kit,
 * the entry lifecycle-failure and version-conflict copy, the shell's slug-redirect rule, and this
 * host's Tiptap body editor.
 */

/**
 * This host's body editor for a collection entry: the post editor's body vocabulary. StarterKit's
 * `codeBlock` is off because the shared list registers its own node of that name. `role` is
 * restated for the reason `use-post-editor.hooks.ts`'s own `editorProps.attributes` gives. The
 * placeholder is the post editor's, copy and default class names included: `.editor-body .is-empty`
 * in `styles.css` draws it.
 */
function useCollectionEntryBodyEditor({ ariaLabel, locale }: { ariaLabel: string; locale: string }, _optional = {}): Editor | null {
  return useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Placeholder.configure({ placeholder: postT({ locale, key: "Start writing…" }) }),
      ...CONTENT_BODY_EXTENSIONS,
    ],
    content: "",
    editorProps: { attributes: { role: "textbox", "aria-label": ariaLabel } },
  });
}

/**
 * The host-owned collaborators every `useCollectionEntryEditor` mount here receives. The body
 * editor takes the same `locale` the hook was given: Jini hands `useBodyEditor` only the label, so
 * reading the locale again inside it made a second, unrelated source for it (and a second fetch
 * when the hook runs on an injected port).
 */
export function collectionEntryEditorHostDeps({ locale }: { locale: string }, _optional = {}): Pick<
  CollectionEntryEditorDependencies<Editor>,
  "kit" | "entryLifecycleFailureMessage" | "versionConflictMessage" | "slugRedirectPath" | "useBodyEditor"
> {
  return {
    kit: collectionsHostKit,
    entryLifecycleFailureMessage,
    versionConflictMessage: VERSION_CONFLICT_MESSAGE,
    slugRedirectPath,
    useBodyEditor: function useBodyEditor({ ariaLabel }) {
      return useCollectionEntryBodyEditor({ ariaLabel, locale });
    },
  };
}

const navigateToEntry: CollectionEntryEditorDependencies<Editor>["navigate"] = (routePath, ...options) =>
  defaultNavigate({ routePath }, ...options);

/**
 * Binds the real `/api/.../content-types`+`/entries` client, `lib/router`'s `navigate`, the
 * resolved `useAdminLocale()` value, and a `COLLECTIONS_DICT`-bound translator — see
 * `collection-entry-editor-dependencies.hooks.ts`. The zero-argument-deps half of the
 * `useX(dependencies)` / `useWiredX()` pair, so `CollectionEntryEditor.tsx` composes this and a
 * test composes {@link useCollectionEntryEditor} with `createFakeCollectionEntryEditorPort`.
 */
export function useWiredCollectionEntryEditor(props: {
  contentTypeKey: string;
  entryId: string | null;
}): JiniCollectionEntryEditorController<Editor> {
  const locale = useAdminLocale();
  const t = ({ key }: { key: string }, _optional = {}): string => collectionEntryEditorText({ locale, key });
  const controller = useCollectionEntryEditor({ props, port: defaultCollectionEntryEditorPort, navigate: navigateToEntry, locale, t, ...collectionEntryEditorHostDeps({ locale }) });
  const { entry, contentType, loaded, loadError } = controller;
  const base = "/collections/" + encodeURIComponent(props.contentTypeKey);
  const active = loaded && !loadError && contentType?.key === props.contentTypeKey;
  useAdminDetailPanel({
    paths: props.entryId ? recordPaths({ base, row: entry }) : [base + "/new"],
    panel: !active ? null : !props.entryId
      ? { kind: "collection_content_type", id: contentType.key, contentTypeKey: contentType.key, version: contentType.version, status: contentType.status }
      : entry && entry.type === contentType.key
        ? { kind: "collection_entry", id: entry.id, contentTypeKey: contentType.key, version: entry.version, status: entry.status } : null,
  });
  return controller;
}
