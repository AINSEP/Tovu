import { useCallback } from "react";

import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { navigate as defaultNavigate } from "@jini-ai/admin/shell/lib/router";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { serverReconnect } from "@/lib/server-reconnect";
import { contentRefreshApplies, subscribeToContentRefresh } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { usePages, type PagesController } from "@jini-ai/admin/pages/hooks/use-pages.hooks";
import type { PagesEventsPort } from "@jini-ai/admin/pages/hooks/pages-port.hooks";

import { t as translate } from "@jini-ai/admin/pages/pages-i18n";
import { pageAdminPath, PAGES_RESOURCE } from "../rules";
import { defaultPagesPort } from "./pages-dependencies.hooks";

/** Host binding: live Pages API, router, locale, and filtered refresh bus. */

/** Jini's usePages retains cached rows and revokes stale request ownership on invalidation.
 * Agent writes can overlap, so its ordering guard must remain in the shared controller.
 */
/** Refresh the list when an agent writes the Pages resource.
 * An outage also invalidates the list because its cached contents predate the recovery. */
export const pagesEvents: PagesEventsPort = {
  subscribe(listener) {
    const stopContentRefresh = subscribeToContentRefresh({
      listener: scope => { if (contentRefreshApplies({ scope, resource: PAGES_RESOURCE })) listener(); },
    });
    const stopReconnect = serverReconnect.subscribe(() => {
      if (serverReconnect.getStatus() === "online") listener();
    });
    return () => {
      stopContentRefresh();
      stopReconnect();
    };
  },
};

/** Bind the shared list controller to this host's collaborators. */
export function useWiredPages(): PagesController<AdminPost> {
  const locale = useAdminLocale();
  const t = useCallback((key: string): string => translate({ locale, key }), [locale]);
  const navigate = useCallback((routePath: string) => defaultNavigate({ routePath }), []);
  return usePages({ port: defaultPagesPort, navigate, t, locale, events: pagesEvents, pageAdminPath });
}
