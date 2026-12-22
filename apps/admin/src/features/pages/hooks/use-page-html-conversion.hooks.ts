import { useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/admin-http/request";
import type { PageEditorController } from "@jini-ai/admin/pages/hooks/use-page-editor.hooks";
import { pageHtmlConversionApi } from "../api/pages-api";
import { PAGE_BODY_MESSAGES } from "../page-editor-i18n";

export type PageHtmlConversionApi = typeof pageHtmlConversionApi;

/** Why an attempt did not convert: copy to translate, plus the server's own reason if it gave one. */
export interface PageConversionFailure {
  message: string;
  reason: string;
}

interface Outcome {
  failure: PageConversionFailure | null;
  /** The stored page may differ from the one on screen. */
  reload: boolean;
}

const CHANGED_ELSEWHERE: Outcome = { failure: { message: PAGE_BODY_MESSAGES.changedElsewhere, reason: "" }, reload: true };

function failedOutcome({ error, wrote }: { error: unknown; wrote: boolean }): Outcome {
  if (error instanceof ApiError && error.status === 409) return CHANGED_ELSEWHERE;
  const reason = error instanceof Error ? error.message : String(error);
  return { failure: { message: PAGE_BODY_MESSAGES.failed, reason }, reload: wrote };
}

/** Converts the page only if it is still the version on screen. */
async function convertPageToHtml({ api, id, expectedVersion }: { api: PageHtmlConversionApi; id: string; expectedVersion: number }): Promise<Outcome> {
  let wrote = false;
  try {
    const { html, version } = await api.read({ id });
    if (version !== expectedVersion) return CHANGED_ELSEWHERE;
    wrote = true;
    await api.write({ id, html, expectedVersion });
    return { failure: null, reload: true };
  } catch (error) {
    return failedOutcome({ error, wrote });
  }
}

/**
 * The "convert to HTML" step of the Page editor: ask, confirm, convert, reload. `generation` changes
 * when the editor must be opened again to read the stored page.
 */
export function usePageHtmlConversion({ api = pageHtmlConversionApi }: { api?: PageHtmlConversionApi }) {
  const [generation, setGeneration] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ pageId: string; failure: PageConversionFailure | null } | null>(null);

  async function convert({ id, version }: { id: string; version: number }) {
    setPending(true);
    const { failure, reload } = await convertPageToHtml({ api, id, expectedVersion: version });
    setResult({ pageId: id, failure });
    setPending(false);
    setConfirming(false);
    if (reload) setGeneration((current) => current + 1);
  }

  return {
    generation,
    confirming,
    pending,
    result,
    ask: () => setConfirming(true),
    cancel: () => setConfirming(false),
    convert,
  };
}

export type PageHtmlConversion = ReturnType<typeof usePageHtmlConversion>;

/** A freshly opened editor starts on Preview; after a conversion, show the HTML that can now be edited. */
export function useOpenHtmlAfterConversion({ controller, result }: { controller: PageEditorController; result: PageHtmlConversion["result"] }) {
  const opened = useRef(false);
  useEffect(() => {
    const { page, setView } = controller;
    if (opened.current || !result || result.failure) return;
    if (page?.id !== result.pageId || page.bodyFormat !== "html") return;
    opened.current = true;
    setView("html");
  });
}
