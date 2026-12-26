import { contributePagesTools, type PagesToolDeps as JiniPagesToolDeps } from "@jini-ai/cms/pages/tool-registrations";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { bindPageMarkupReview } from "./markup-review-store.js";
import type { ToolRegistration } from "@jini-ai/core";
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
import { NO_THEME_ID } from "#src/contracts/core/theme-ids";
import { resolveActiveTheme, themeRosterPorts, type DiscoveredTheme } from "../theme/index.js";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { scanHtmlRegions } from "@jini-ai/vibecoding/html/node";
import { handlesMadeAmbiguous, locateRegion, moveRegion, regionHandlesIn, replaceRegionInner, untaggedTopLevelSections } from "@jini-ai/vibecoding/html";

export interface PagesToolDeps extends JiniPagesToolDeps {
  /** The host's render-time theme inputs; absent only in standalone page-store consumers. */
  themes?: DiscoveredTheme[];
  themesDir?: string;
  resolveActiveThemeId?: () => Promise<string>;
  /** The command gateway every real assistant HTML change is recorded through (one scoped change set each). */
  executeCommand: ExecuteCommandFn;
  clock: Clock;
  idGen: IdGenerator;
  changeSets: ChangeSetRepoPort;
  outbox?: OutboxPort;
  /** FIX 11: whether this composition has one rollback boundary over an HTML write and its record. */
  recordedHtmlWrites: RecordedHtmlWrites;
}

/**
 * Give page authors the vocabulary the public renderer actually uses, including fallback themes.
 * No token names are invented for an unstyled site or a standalone page-store consumer.
 * @param required.deps The host's current theme roster and active-theme resolver.
 * @returns The resolved theme's default tokens and light overrides, or null without a theme.
 * @throws Propagates host settings/discovery failures rather than advertising stale token names.
 * @complexity O(t) in installed themes, plus the existing roster sync when disk state changed.
 */
async function readPageTheme(
  { deps }: { deps: PagesToolDeps },
  _options: Record<string, never> = {},
) {
  if (!deps.themes || !deps.resolveActiveThemeId) return null;
  if (deps.themesDir) syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
  const theme = resolveActiveTheme({ deps: { themes: deps.themes }, activeThemeId: await deps.resolveActiveThemeId() });
  if (theme === null || theme === NO_THEME_ID) return null;
  return { id: theme.manifest.id, tokens: theme.tokens, tokensLight: theme.tokensLight };
}

export const pagesAgentToolCatalog = createPagesAgentToolCatalog({ editHtmlPermission: PAGES_EDIT_HTML_PERMISSION, authoringContract: PAGE_HTML_CONTRACT, editGuidance: ASSISTANT_CONTENT_EDIT_GUIDANCE });

/** Short, HTML-free summaries: change-set summaries are listed to the model and to History. */
const SUMMARY: Readonly<Record<PageHtmlOperation, string>> = {
  pages_write_html: "Assistant rewrote a page's HTML",
  pages_write_region: "Assistant edited a page section",
  pages_move_region: "Assistant moved a page section",
};

export const pagesToolHost = {
  catalog: pagesAgentToolCatalog,
  editHtmlPermission: PAGES_EDIT_HTML_PERMISSION,
  regions: { scanHtmlRegions, handlesMadeAmbiguous, locateRegion, moveRegion, regionHandlesIn, replaceRegionInner, untaggedTopLevelSections },
  readTheme: readPageTheme,
  recordWrite: ({ deps }: { deps: PagesToolDeps }): RecordPageHtmlWritePort => (required, optional) => recordAssistantPageHtmlWrite({ deps: { ...deps, editPermission: PAGES_EDIT_HTML_PERMISSION, summary: SUMMARY }, ...required }, optional),
};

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

export function contributeSitePagesTools(_required: Record<string, never>, _options = {}) {
  const contribution = contributePagesTools({ host: pagesToolHost });
  return { ...contribution, build: (deps: PagesToolDeps, surfaces?: HumanConfirmSurfaceDeps) => {
    const review = bindPageMarkupReview({ pagesHtmlStore: deps.pagesHtmlStore, surfaces });
    return contribution.build({ ...deps, pagesHtmlStore: review.store }, undefined)
      .map(registration => review.wrap({ registration }))
      .map(registration => warnOnPageHtmlWrite({ registration }));
  } };
}
