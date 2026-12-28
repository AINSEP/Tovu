import "./jini-admin-tokens.css";
import "@jini-ai/admin/shell/components/AdminFailureNotice/admin-failure-notice.css";
import "@jini-ai/admin/shell/components/ServerRestartingBanner/server-restarting-banner.css";
import { AdminFailureNotice, type AdminFailureNoticeProps } from "@jini-ai/admin/shell/components/AdminFailureNotice/AdminFailureNotice";
import { ServerRestartingBanner, type ServerRestartingBannerProps } from "@jini-ai/admin/shell/components/ServerRestartingBanner/ServerRestartingBanner";
import { useServerConnectionBanner } from "@jini-ai/admin/shell/components/ServerRestartingBanner/hooks/use-server-connection-status.hooks";
import { t } from "@jini-ai/admin/shell/components/shared-components-i18n";
import { tRecovery } from "./admin-recovery-i18n";
import { adminFailureChannel } from "./admin-failure-channel";
import { serverReconnect } from "./server-reconnect";
import type { ServerReconnect } from "@jini-ai/admin/browser/server-reconnect";

/**
 * @file Tovu's bindings for the `@jini-ai/admin` shell notices mounted outside `App` (so they also show on
 * the login and boot screens): the admin's one reconnect store and failure channel, the banner's product
 * copy, and the translated Dismiss label. The Jini components take all of these as required props.
 */

/** What the banner shows for each status; `null` = nothing (the server is answering). */
const SERVER_BANNER_TEXT = {
  online: null,
  reconnecting: "Server restarting… reconnecting. Nothing you typed is lost.",
  unreachable: "Can't reach the server. Try again to reconnect.",
} as const satisfies ServerRestartingBannerProps["text"];

/** Read the document locale on connection changes, including before sign-in. */
const useLocalizedConnectionBanner: ServerRestartingBannerProps["useServerConnectionBannerHook"] = ({ reconnect }) => {
  const locale = typeof document === "undefined" ? "en" : document.documentElement.lang || "en";
  return useServerConnectionBanner({
    reconnect,
    text: {
      online: null,
      reconnecting: tRecovery({ locale, key: SERVER_BANNER_TEXT.reconnecting }),
      unreachable: tRecovery({ locale, key: SERVER_BANNER_TEXT.unreachable }),
    },
  });
};

/**
 * The live server-connection status (`lib/server-reconnect.ts`) and the banner line for it.
 * @param optional.reconnect - Injectable for tests; defaults to the app's one instance.
 * Now: the status hook itself is `@jini-ai/admin`'s `useServerConnectionBanner`; this component
 * binds the reconnect store and the banner copy into it.
 */
export function TovuServerRestartingBanner({ reconnect = serverReconnect }: { reconnect?: ServerReconnect } = {}) {
  return <ServerRestartingBanner reconnect={reconnect} text={SERVER_BANNER_TEXT} useServerConnectionBannerHook={useLocalizedConnectionBanner} />;
}

/** The page-wide failure notice over `adminFailureChannel`; remaining props pass to the kit ErrorNotice. */
export function TovuAdminFailureNotice(notice: Omit<AdminFailureNoticeProps, "channel" | "dismissLabel"> = {}) {
  // This notice also mounts before sign-in; reuse the shell's document locale without reading settings.
  const locale = typeof document === "undefined" ? "en" : document.documentElement.lang || "en";
  return <AdminFailureNotice channel={adminFailureChannel} dismissLabel={t({ locale, key: "Dismiss error" })} {...notice} />;
}
