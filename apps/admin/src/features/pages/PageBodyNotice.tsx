import { agentHandle } from "@jini-ai/core/agent-handles";
import { ConfirmDialog } from "@jini-ai/admin/react";
import type { PageEditorController } from "@jini-ai/admin/pages/hooks/use-page-editor.hooks";

import type { PageHtmlConversion } from "./hooks/use-page-html-conversion.hooks";
import { PAGE_BODY_MESSAGES } from "./page-editor-i18n";

interface PageBodyNoticeProps {
  controller: PageEditorController;
  conversion: PageHtmlConversion;
}

function ConvertStep({ controller, conversion }: PageBodyNoticeProps) {
  const { t, page, dirty, saving } = controller;
  const unsaved = dirty || saving;
  return (
    <>
      <p>{t(PAGE_BODY_MESSAGES.readOnly)}</p>
      {unsaved ? <p>{t(PAGE_BODY_MESSAGES.saveFirst)}</p> : null}
      <button type="button" className="btn-secondary" disabled={unsaved || conversion.pending} onClick={conversion.ask} {...agentHandle({ handle: "page-convert-to-html" }, { role: "button", label: "Convert this document-format page to HTML so it can be edited" })}>
        {t(PAGE_BODY_MESSAGES.convert)}
      </button>
      <ConfirmDialog
        open={conversion.confirming}
        agentHandle="page-convert-to-html-confirm"
        title={t(PAGE_BODY_MESSAGES.confirmTitle)}
        body={<p>{t(PAGE_BODY_MESSAGES.confirmBody)}</p>}
        confirmLabel={t(PAGE_BODY_MESSAGES.confirm)}
        cancelLabel={t("Cancel")}
        pending={conversion.pending}
        onConfirm={() => void conversion.convert({ id: page!.id, version: page!.version })}
        onCancel={conversion.cancel}
      />
    </>
  );
}

/** The last conversion's failure, when that conversion was for this page. */
function conversionFailure({ result, pageId }: { result: PageHtmlConversion["result"]; pageId: unknown }) {
  return result && result.pageId === pageId ? result.failure : null;
}

/**
 * Above the editor for a page whose text cannot be edited here (with the way to convert it), and for
 * a conversion that did not go through. `page-body-read-only` also hides the editing tabs (pages.css).
 */
export function PageBodyNotice({ controller, conversion, readOnly }: PageBodyNoticeProps & { readOnly: boolean }) {
  const { t, page } = controller;
  const failure = conversionFailure({ result: conversion.result, pageId: page?.id });
  if (!readOnly && !failure) return null;
  return (
    <div className={readOnly ? "notice warning page-body-read-only" : "notice warning"} role="status">
      {failure ? <p>{`${t(failure.message)} ${failure.reason}`.trim()}</p> : null}
      {readOnly ? <ConvertStep controller={controller} conversion={conversion} /> : null}
    </div>
  );
}
