import { contributePagesTools, type PagesToolDeps as JiniPagesToolDeps } from "@jini-ai/cms/pages/tool-registrations";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { bindPageMarkupReview } from "./markup-review-store.js";
import type { ManagedVideoDeps } from "./managed-video-embeds.js";
import { isNonArrayRecord, type ToolRegistration } from "@jini-ai/core";
import { htmlConsentWarning } from "@tovu/contracts/html-consent-warning";
import type { ChangeSetRepoPort, ExecuteCommandFn, OutboxPort } from "@jini-ai/core/contracts/events";
import type { Clock, IdGenerator } from "@jini-ai/core/primitives";
import type { RecordedHtmlWrites, RecordPageHtmlWritePort } from "@jini-ai/core/contracts/site/page-html-store";
import { createPagesAgentToolCatalog } from "@jini-ai/cms/pages/agent-tools";
import { PAGES_EDIT_HTML_PERMISSION } from "./permissions.js";
import { ASSISTANT_CONTENT_EDIT_GUIDANCE } from "@tovu/contracts/assistant-content-guidance";
import { PAGE_HTML_CONTRACT } from "../../contracts/core/page-html.js";
import { recordAssistantPageHtmlWrite } from "@jini-ai/cms/pages/html-change-recording";
import type { PageHtmlOperation } from "@jini-ai/core/contracts/site/page-html-store";
import { scanHtmlRegions } from "@jini-ai/vibecoding/html/node";
import { handlesMadeAmbiguous, locateRegion, moveRegion, regionHandlesIn, replaceRegionInner, untaggedTopLevelSections } from "@jini-ai/vibecoding/html";

export interface PagesToolDeps extends JiniPagesToolDeps, ManagedVideoDeps {
  /** The command gateway every real assistant HTML change is recorded through (one scoped change set each). */
  executeCommand: ExecuteCommandFn;
  clock: Clock;
  idGen: IdGenerator;
  changeSets: ChangeSetRepoPort;
  outbox?: OutboxPort;
  /** FIX 11: whether this composition has one rollback boundary over an HTML write and its record. */
  recordedHtmlWrites: RecordedHtmlWrites;
}

/** The active theme's default tokens and light overrides that page authors may use, or null without a theme. */
export type PageTheme = { id: string; tokens: unknown; tokensLight: unknown };

/** Reads the {@link PageTheme} for the deps a page tool runs with. The theme owner implements it
 *  (`features/theme`'s `readPageTheme`); composition hands it in, so pages never resolves themes itself. */
export type ReadPageTheme<D> = (required: { deps: D }) => Promise<PageTheme | null>;

export const pagesAgentToolCatalog = createPagesAgentToolCatalog({
  editHtmlPermission: PAGES_EDIT_HTML_PERMISSION, authoringContract: PAGE_HTML_CONTRACT, editGuidance: ASSISTANT_CONTENT_EDIT_GUIDANCE,
}).map((tool) => {
  const properties = { value: tool.inputSchema?.properties };
  const fullWrite = tool.name === "pages_write_html";
  if ((!fullWrite && tool.name !== "pages_write_region") || !isNonArrayRecord(properties)) return tool;
  const fullWriteGuide = fullWrite ? " For a page with saved rich text, pass convertRichText: true only when the person asks to convert it to HTML." : "";
  return { ...tool,
    description: tool.description + fullWriteGuide + " Preserve existing video and iframe embeds. Set removeMediaEmbeds to true only when asked to remove or replace them.",
    inputSchema: { ...tool.inputSchema, properties: { ...properties.value,
      ...(fullWrite ? { convertRichText: { type: "boolean", description: "Set true only for an explicit request to convert a page with saved rich text into HTML. An empty page does not need this flag." } } : {}),
      removeMediaEmbeds: { type: "boolean", description: "Set true only for an explicit request to remove or replace existing video or iframe embeds." },
    } },
  };
});

/** Short, HTML-free summaries: change-set summaries are listed to the model and to History. */
const SUMMARY: Readonly<Record<PageHtmlOperation, string>> = {
  pages_write_html: "Assistant rewrote a page's HTML",
  pages_write_region: "Assistant edited a page section",
  pages_move_region: "Assistant moved a page section",
};

/** The host half of Jini's page tools, bound to the injected theme reader. */
export function createPagesToolHost<D extends PagesToolDeps>({ readTheme }: { readTheme: ReadPageTheme<D> }, _options = {}) {
  return {
    catalog: pagesAgentToolCatalog,
    editHtmlPermission: PAGES_EDIT_HTML_PERMISSION,
    regions: { scanHtmlRegions, handlesMadeAmbiguous, locateRegion, moveRegion, regionHandlesIn, replaceRegionInner, untaggedTopLevelSections },
    readTheme,
    recordWrite: ({ deps }: { deps: D }): RecordPageHtmlWritePort => (required, optional) => recordAssistantPageHtmlWrite({ deps: { ...deps, editPermission: PAGES_EDIT_HTML_PERMISSION, summary: SUMMARY }, ...required }, optional),
  };
}

/** Add the site-specific notice after each successful authoring call, including items run in batches. */
function warnOnPageHtmlWrite({ registration }: { registration: ToolRegistration }, _options = {}): ToolRegistration {
  const { id } = registration.descriptor;
  if (id !== "pages_write_html" && id !== "pages_write_region") return registration;

  return { ...registration, handler: async (ctx, options) => {
    const result = await registration.handler(ctx, options) as { written: boolean; warning?: string };
    if (!result.written) return result;
    const { html } = ctx.input as { html: string };
    const warning = htmlConsentWarning({ html });
    return warning ? { ...result, warning: [result.warning, warning].filter(Boolean).join(" ") } : result;
  } };
}

export function contributeSitePagesTools<D extends PagesToolDeps>({ readTheme }: { readTheme: ReadPageTheme<D> }, _options = {}) {
  const contribution = contributePagesTools<D>({ host: createPagesToolHost({ readTheme }) });
  return { ...contribution, build: (deps: D, surfaces?: HumanConfirmSurfaceDeps) => {
    const review = bindPageMarkupReview({ pagesHtmlStore: deps.pagesHtmlStore, postRepo: deps.postRepo, media: deps, surfaces });
    return contribution.build({ ...deps, pagesHtmlStore: review.store }, undefined)
      .map(registration => review.wrap({ registration }))
      .map(registration => warnOnPageHtmlWrite({ registration }));
  } };
}
