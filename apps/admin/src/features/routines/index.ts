import { t, UNAVAILABLE_KEY } from "./routines-i18n";
import { createElement } from "react";
import { useRoutineSchedulePicker } from "./routine-schedule-picker";
import { useHostAdminLocale } from "../../hooks/admin-locale-dependencies.hooks";
import { authenticatedAdminRequest } from "../../lib/admin-http/request";
import { routinesKit } from "../../integrations/jini-kits";
import { RoutinesMount } from "@jini-ai/admin/screens/routines/RoutinesMount";
import { useRoutinesController, type RoutinesFocus, type RoutinesTimers } from "@jini-ai/admin/screens/routines/Routines.hooks";
import { createRoutinesApi } from "@jini-ai/admin/screens/routines/routines-api";
import { useConversationLinkBuilder } from "./use-conversation-deep-link";


/**
 * @file Host binding for the Routines screen: the one place that picks the live session request,
 * browser timers/focus and the kit. Why: the screen and controller take all of these as injected
 * values; production wiring lives here so panels.tsx imports one name.
 */
const ROUTINES_BASE_PATH = "/api/admin/assistant/routines";
const api = createRoutinesApi({
  basePath: ROUTINES_BASE_PATH,
  requestAdminJson: (request) => authenticatedAdminRequest(request, { basePath: ROUTINES_BASE_PATH, requireJson: true }),
});
const timers: RoutinesTimers = { setInterval: (callback, ms) => window.setInterval(callback, ms), clearInterval: (handle) => window.clearInterval(handle as number) };
const focus: RoutinesFocus = { subscribe: (callback) => { window.addEventListener("focus", callback); return () => window.removeEventListener("focus", callback); } };
const useBoundRoutinesController = ({ visible }: { visible: boolean }) => useRoutinesController({ api, visible, focus, timers });

export function Routines({ releaseEnabled }: { releaseEnabled: boolean }) {
  return createElement(RoutinesMount, {
    useAdminLocaleHook: useHostAdminLocale, useRoutinesController: useBoundRoutinesController, useSchedulePicker: useRoutineSchedulePicker,
    useConversationDeepLink: useConversationLinkBuilder, kit: routinesKit, releaseEnabled, theme: "light", visible: true, t, unavailableKeys: UNAVAILABLE_KEY, desktopNoticeKey: "Routines run only while Tovu desktop is open and your computer is awake.",
  });
}
