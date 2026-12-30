import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bindStaticSiteTab, createStaticSiteTabProps } from "@jini-ai/devops/deploy/react/StaticSiteTab";
import { Icon, useWiredCopyToClipboard } from "@jini-ai/ui";
import { PUBLISH_RUN_RESULT_CLASSES } from "./deployment-classes";
import { LINE_ICON } from "@jini-ai/admin/shell/components/line-icon";
import { copy, STATIC_SITE_CAPABILITIES } from "./deployment-host-policy";
import { asciiSlug } from "@jini-ai/admin/shell/lib/ascii-slug";
import { STATIC_SITE_CONTROLLER_BINDINGS, useProjectAwareStaticPublish } from "./StaticSiteTab.hooks";
import { CredentialHint } from "@/components/CredentialHint";
import { SecretInput } from "@jini-ai/admin/shell/components/SecretInput/SecretInput";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { adminHref, navigate } from "@jini-ai/admin/shell/lib/router";
import { TabBar } from "@jini-ai/ui/tab-strip";
import { ErrorNotice } from "@jini-ai/ui/panel-kit";
import { t } from "./deployment-host-i18n";
import { RegistrarInstructions } from "./RegistrarInstructions";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import { PublishConsentNotice, PublishConsentReview, readPublishConsentReview } from "./PublishConsentNotice";

const baseStaticSiteTabProps = createStaticSiteTabProps({
  ...STATIC_SITE_CONTROLLER_BINDINGS,
  hooks: {
    useAdminLocale,
    useWiredCopyToClipboard,
  },
  kit: { Icon, CredentialHint, SecretInput, TabBar, ErrorNotice },
  deps: {
    PUBLISH_RUN_RESULT_CLASSES,
    LINE_ICON,
    copy: {
      credentialSubtitle: copy.credentialSubtitle,
      exportDescription: "Tovu writes every published post, the home page, products and theme pages into the folder you name.",
      exportCommand: "tovu export <dir>",
      storedTokenNotice: "Stored encrypted on the server. Once saved, Tovu never displays it again.",
      pickerTokenNotice: "token. Pick which one Tovu publishes with.",
      productName: "Tovu",
    },
    asciiSlug,
    STATIC_SITE_CAPABILITIES,
    createStaticSiteTabTranslator: ({ locale }: { locale: string }, _options = {}) =>
      (key: string): string => t({ locale, key }),
    adminHref,
    navigate,
    t,
    VIEWER_TIME_ZONE,
    pluginsPath: "/addons/agent-plugins",
    accessTokensPath: "/access-tokens?tab=access-tokens",
  },
});

export const STATIC_SITE_TAB_PROPS = {
  ...baseStaticSiteTabProps,
  hooks: { ...baseStaticSiteTabProps.hooks, useStaticPublishHook: useProjectAwareStaticPublish },
};

type TabProps = typeof STATIC_SITE_TAB_PROPS;
type ExportRun = ReturnType<TabProps["hooks"]["useStaticExportHook"]>["run"];

const SERVER_WARNINGS = [
  { attribute: "action", key: "Forms on these pages will not send on a static host: {pages}" },
  { attribute: "href", url: "/signin", key: "Sign-in links on these pages will not work on a static host: {pages}" },
];

const PUBLISH_TIMING_KEY = "This is immediately live on the public internet once it finishes — there is no draft or review step.";
const PUBLISH_SERVER_WARNING = "Comments, newsletter signup, confirmation and unsubscribe, member sign-in and account actions, checkout, and the visitor assistant need a server and will be disabled. Site search also needs a server. Built-in analytics and cookie consent receipts also need a server. Forms need a receiver.";

/** Pages with a form or link that needs a server, as one comma-separated line. O(n) references. */
function serverPages({ run, attribute, url }: { run: ExportRun | undefined; attribute: string; url?: string }, _options = {}): string {
  const dropped = run?.droppedReferences ?? [];
  const found = dropped.filter(reference =>
    reference.reason === "needs-server" && reference.attribute === attribute && (url === undefined || reference.url === url),
  );
  return [...new Set(found.map(reference => reference.page))].join(", ");
}

/** The engine's export card shows counts and failures only, so the tab adds the needs-a-server warnings itself.
 * It reads the run by observing the tab's own controller rather than polling a second time. */
export function bindStaticSiteTabWithFormWarning({ props }: { props: TabProps }, _options = {}) {
  return function StaticSiteTabWithFormWarning() {
    const [run, setRun] = useState<ExportRun | undefined>();
    const [preview, setPreview] = useState<ReturnType<TabProps["hooks"]["useStaticPublishHook"]>["preview"]>();
    const locale = props.hooks.useAdminLocale();
    const connections = useRef<ReadonlyMap<string, string>>(new Map());
    // Built once: a new hook or component identity on each render would remount the tab.
    const [Tab] = useState(() => {
      function useReportingExport() {
        const controller = props.hooks.useStaticExportHook();
        useEffect(() => setRun(controller.run), [controller.run]);
        return controller;
      }
      function useReportingPublish() {
        const controller = props.hooks.useStaticPublishHook({}, { currentConnection: target => ({ id: connections.current.get(target) }) });
        useEffect(() => setPreview(controller.preview), [controller.preview]);
        return { ...controller, t: (key: string) => key === PUBLISH_TIMING_KEY
          ? `${controller.t(key)} ${controller.t(PUBLISH_SERVER_WARNING)}` : controller.t(key) };
      }
      const useCredentials = props.hooks.usePublishCredentialsHook;
      function useReportingCredentials(required: Parameters<typeof useCredentials>[0]) {
        const controller = useCredentials(required);
        useLayoutEffect(() => {
          connections.current = new Map((controller.rows ?? []).flatMap(row => row.saved ? [[row.providerId, row.saved.id] as const] : []));
        }, [controller.rows]);
        return controller;
      }
      return bindStaticSiteTab({ ...props, hooks: { ...props.hooks, useStaticExportHook: useReportingExport, useStaticPublishHook: useReportingPublish, usePublishCredentialsHook: useReportingCredentials } });
    });
    return (
      <>
        {SERVER_WARNINGS.map(({ attribute, key, url }) => {
          const pages = serverPages({ run, attribute, url });
          return pages ? (
            <div key={attribute} className="notice warning" role="status">
              {t({ locale, key }).replace("{pages}", () => pages)}
            </div>
          ) : null;
        })}
        <Tab />
        <RegistrarInstructions preview={preview} locale={locale} />
      </>
    );
  };
}

function createStaticPublishHook({ setReview }: { setReview: (review: ReturnType<typeof readPublishConsentReview>) => void }) {
  const { port } = STATIC_SITE_CONTROLLER_BINDINGS.staticPublish.deps;
  const triggerPublish: typeof port.triggerPublish = async (required, optional) => {
    setReview(undefined);
    try {
      return await port.triggerPublish(required, optional);
    } catch (error) {
      // Capture the typed refusal before the controller formats it as a general failure.
      setReview(readPublishConsentReview({ error }));
      throw error;
    }
  };
  const usePublish: typeof useProjectAwareStaticPublish = (required, options = {}) =>
    useProjectAwareStaticPublish(required, { ...options, triggerPublish });
  return usePublish;
}

export function StaticSiteTab({ createPublishHook = createStaticPublishHook }: { createPublishHook?: typeof createStaticPublishHook } = {}) {
  const [review, setReview] = useState<ReturnType<typeof readPublishConsentReview>>();
  const [Tab] = useState(() => {
    return bindStaticSiteTabWithFormWarning({ props: {
      ...STATIC_SITE_TAB_PROPS,
      kit: { ...STATIC_SITE_TAB_PROPS.kit, ErrorNotice: PublishConsentNotice },
      hooks: { ...STATIC_SITE_TAB_PROPS.hooks, useStaticPublishHook: createPublishHook({ setReview }) },
    } });
  });
  return <PublishConsentReview.Provider value={review}><Tab /></PublishConsentReview.Provider>;
}
