import { useCallback } from "react";
import { EditorContent, type Editor } from "@tiptap/react";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { isRecord } from "@jini-ai/core/records";
import { CollectionEntryEditor as CmsCollectionEntryEditor } from "@jini-ai/cms/react/collections/CollectionEntryEditor";
import { WidgetEmbedInsertControl } from "../../lib/widget-embed-extension";
import { useWiredCollectionEntryEditor } from "./hooks/use-collection-entry-editor.hooks";
import { ServerLabel } from "@/components/status-labels";
import { TermPicker } from "@jini-ai/admin/screens/taxonomy/TermPicker";
import { useTermListReveal } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks";
import { SuggestInput } from "@jini-ai/ui/admin-widgets";
import { useWiredTermPicker } from "../taxonomy/taxonomy-wired.hooks";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { t as translate } from "./collections-i18n";
import { useJsonFieldControl } from "@jini-ai/admin/screens/collections/hooks/use-json-field-control.hooks";

/** Reads `fieldsJson.ext.site.{name}` defensively — the JSON shape is server-validated, not
 * client-typed, so this never assumes a key is present. */
function readExtSiteField({ fieldsJson, name }: { fieldsJson: unknown; name: string }, _optional = {}): unknown {
  const fields = { value: fieldsJson };
  if (!isRecord(fields)) return undefined;
  const ext = { value: fields.value.ext };
  if (!isRecord(ext)) return undefined;
  const site = { value: ext.value.site };
  if (!isRecord(site)) return undefined;
  return site.value[name];
}

function BodyEditor({ editor, useAdminLocaleHook = useAdminLocale }: { editor: Editor | null; useAdminLocaleHook?: typeof useAdminLocale }) {
  const locale = useAdminLocaleHook();
  const t = ({ key }: { key: string }) => translate({ locale, key });
  // The shell draws the box: without it the empty body was blank space under a bare strip.
  return <div className="editor-shell">
        <div className="editor-toolbar" role="toolbar" aria-label={t({ key: "Formatting" })}>
          <div className="grp">
            <WidgetEmbedInsertControl editor={editor} agentHandle="entry-insert-widget" />
          </div>
        </div>
        {/* `role: "field"`, not `region`: this is a TipTap `contenteditable`, which the page driver
            treats as a fillable rich-text surface (see its `isEditableRegion`) — same convention
            `PostEditor.tsx`'s own `post-body` handle documents. */}
        <div
          className="editor-body"
          {...agentHandle({ handle: "entry-body" }, { role: "field", label: "This entry's rich-text body content" })}
        >
          <EditorContent editor={editor} />
        </div>
  </div>;
}

function EntryTerms({ contentType, contentId }: { contentType: string; contentId: string }) {
  return <TermPicker contentType={contentType} contentId={contentId} useTermPickerHook={useWiredTermPicker} useTermListRevealHook={useTermListReveal} SuggestInput={SuggestInput} />;
}

export function CollectionEntryEditor({
  useAdminLocaleHook = useAdminLocale,
  useCollectionEntryEditorHook = useWiredCollectionEntryEditor,
  useJsonFieldControlHook = useJsonFieldControl,
  ...props
}: {
  contentTypeKey: string;
  entryId: string | null;
  useAdminLocaleHook?: typeof useAdminLocale;
  useCollectionEntryEditorHook?: typeof useWiredCollectionEntryEditor;
  useJsonFieldControlHook?: typeof useJsonFieldControl;
}) {
  // The CMS takes component types. Keep the editor mounted across ordinary rerenders.
  const EntryBody = useCallback(({ editor }: { editor: Editor | null }) =>
    <BodyEditor editor={editor} useAdminLocaleHook={useAdminLocaleHook} />, [useAdminLocaleHook]);
  const EntryStatus = useCallback(({ value }: { value: string }) =>
    <ServerLabel value={value} useAdminLocaleHook={useAdminLocaleHook} />, [useAdminLocaleHook]);
  return <CmsCollectionEntryEditor {...props}
    useCollectionEntryEditorHook={useCollectionEntryEditorHook} useJsonFieldControlHook={useJsonFieldControlHook}
    BodyEditor={EntryBody} EntryTerms={EntryTerms} ServerLabel={EntryStatus}
    entryListHref={({ contentTypeKey }) => `/admin/collections/${contentTypeKey}`} readStoredField={readExtSiteField} />;
}
