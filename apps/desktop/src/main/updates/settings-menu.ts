/**
 * The app-wide Settings menu (Automatic updates, and the product-sharing checkboxes when product
 * telemetry booted), its in-place refresh after the first-run sharing dialog, and the own-server
 * mode application menu that carries it. Templates only: `main.ts` hands them to Electron's `Menu`.
 */
import path from "node:path";
import type { MenuItemConstructorOptions } from "electron";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { persistedCheckbox, refreshCheckboxesByLabel } from "@jini-ai/desktop-host/electron/preferences";
import type { ApplicationMenuPort } from "@jini-ai/desktop-host/electron/preferences";
import { automaticUpdatesMenu, readAutomaticUpdates } from "../../desktop-update-preference.ts";
import { maximumLiveSiteViewsMenu, readMaximumLiveSiteViews } from "../../site-view-preference.ts";
import { readLocalPreference, writeLocalPreference, type LocalPreference } from "../../desktop-local-preferences.ts";
import { desktopCopy, localPreferencesCopy } from "../../desktop-i18n.ts";
import { appMenus, CLOSE_ITEM, EDIT_MENU, pageWindowMenus, WINDOW_MENU } from "../windows/page-window-menu.ts";
import { CRASHES_LABEL, USAGE_LABEL, productTelemetryMenu, readProductTelemetryPreference, writeProductTelemetryPreference } from "../../product-telemetry-preference.ts";
import type { ProductTelemetryPreference } from "../../product-telemetry-preference.ts";

/** Shown when a sharing choice cannot be persisted; the same words the first-run dialog uses. */
export const SHARING_SAVE_ERROR = "Your sharing choice could not be saved. No choice was changed.";

/** Retain the cause locally while the native dialog uses fixed guidance. */
export function logSharingFailure({ error }: { error: unknown }, _optional = {}): void {
  console.warn("Could not complete the sharing prompt or preference change.", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
}

/** The durable desktop preferences file (automatic updates, product sharing) in Electron's userData. */
export function desktopPreferencesPath({ userData }: { userData: string }, _optionalArgs = {}): string {
  return path.join(userData, "desktop-preferences.json");
}

/** The booted product telemetry's slice the menu reads; `launch` is unset when nothing booted. */
interface ProductMenuSource {
  launch: unknown;
  consentChanged(preference: ProductTelemetryPreference): void;
}

/**
 * Settings: Automatic updates, plus the two sharing checkboxes when product telemetry booted.
 * Every checkbox persists before it applies; a failed save shows a native error box.
 * @complexity O(1) plus the preference reads.
 */
export function desktopSettingsMenu({ locale, preferencePath, product, setAutomaticUpdates, setMaximumLiveSiteViews, showErrorBox }: {
  locale: string;
  preferencePath: string;
  product: ProductMenuSource;
  setAutomaticUpdates: (args: { enabled: boolean }) => void;
  setMaximumLiveSiteViews: (args: { maximumLiveSiteViews: number }) => void;
  showErrorBox: (required: { title: string; content: string }) => void;
}, {
  readAutomatic = readAutomaticUpdates,
  readSharing = readProductTelemetryPreference,
  writeSharing = writeProductTelemetryPreference,
  readViewMaximum = readMaximumLiveSiteViews,
}: {
  readAutomatic?: typeof readAutomaticUpdates;
  readSharing?: typeof readProductTelemetryPreference;
  writeSharing?: typeof writeProductTelemetryPreference;
  readViewMaximum?: typeof readMaximumLiveSiteViews;
} = {}): MenuItemConstructorOptions & { submenu: MenuItemConstructorOptions[] } {
  const settings = automaticUpdatesMenu({
    locale,
    enabled: readAutomatic({ preferencePath }),
    setEnabled: setAutomaticUpdates,
    onError: ({ error }) => showErrorBox({ title: desktopCopy({ locale }).saveUpdateError,
      content: error instanceof Error ? error.message : String(error) }),
  });
  const submenu: MenuItemConstructorOptions[] = [...settings.submenu];
  if (product.launch) submenu.push(...productTelemetryMenu({
    preference: readSharing({ preferencePath }),
    save: ({ patch }) => writeSharing({ preferencePath, patch }),
    changed: ({ preference }) => product.consentChanged(preference),
    onError: ({ error }) => {
      logSharingFailure({ error });
      showErrorBox({ title: "Tovu", content: SHARING_SAVE_ERROR });
    },
  }));
  submenu.push(maximumLiveSiteViewsMenu({
    maximumLiveSiteViews: readViewMaximum({ preferencePath }),
    setMaximum: setMaximumLiveSiteViews,
    onError: ({ error }) => showErrorBox({ title: 'Tovu', content: error instanceof Error ? error.message : String(error) }),
  }));
  submenu.push(...localPreferencesMenu({ locale, preferencePath, showErrorBox }));
  return { label: settings.label, submenu };
}

const LOCAL_MENU_KEYS = ["desktopAutomation", "localFailureRecords"] as const;

function localPreferencesMenu({ locale, preferencePath, showErrorBox }: {
  locale: string; preferencePath: string; showErrorBox: (required: { title: string; content: string }) => void;
}, _optional = {}): MenuItemConstructorOptions[] {
  const copy = localPreferencesCopy({ locale });
  return LOCAL_MENU_KEYS.map(key => persistedCheckbox({
    label: copy[key], checked: readLocalPreference({ preferencePath, key }),
    save: ({ checked }) => writeLocalPreference({ preferencePath, key, enabled: checked }),
    onError: () => showErrorBox({ title: copy.saveError, content: copy.retry }),
  }));
}

export function refreshLocalPreference({ menu, locale, key, enabled }: {
  menu: ApplicationMenuPort; locale: string; key: LocalPreference; enabled: boolean;
}, _optional = {}): void {
  refreshCheckboxesByLabel({ menu, checked: { [localPreferencesCopy({ locale })[key]]: enabled } });
}

/** Refresh checkbox state after the dialog without rebuilding other menus. O(n) menu items. */
export function refreshProductMenu({ menu, preferencePath }: { menu: ApplicationMenuPort; preferencePath: string }, {
  readSharing = readProductTelemetryPreference,
}: { readSharing?: typeof readProductTelemetryPreference } = {}): void {
  const preference = readSharing({ preferencePath });
  refreshCheckboxesByLabel({ menu, checked: { [CRASHES_LABEL]: preference.crashes, [USAGE_LABEL]: preference.usage } });
}

/**
 * The own-server mode application menu. The "Window" menu's native `role: "windowMenu"` (macOS) is
 * the site switcher itself — every open site is a distinctly-titled window, and macOS lists and
 * switches between them for free; nothing custom was built for this. "Open Recent" is rebuilt on
 * every call (see `main.ts`'s `refreshAppMenu`) so a just-opened site appears there next time.
 * @complexity O(n) in the MRU length (bounded, see `site-dir-store.ts`'s `MAX_RECENT_SITE_DIRS`).
 */
export function ownServerMenuTemplate({ platform, recents, settings, openNewSite, openRecent }: {
  platform: NodeJS.Platform;
  recents: readonly string[];
  settings: MenuItemConstructorOptions;
  openNewSite: () => void;
  openRecent: (args: { dir: string }) => void;
}, _optionalArgs = {}): MenuItemConstructorOptions[] {
  return [
    ...appMenus({ platform }),
    {
      label: "File",
      submenu: [
        { label: "Open Site…", accelerator: "CmdOrCtrl+O", click: () => openNewSite() },
        {
          label: "Open Recent",
          submenu:
            recents.length === 0
              ? [{ label: "No recent sites", enabled: false }]
              : recents.map((dir) => ({ label: dir, click: () => openRecent({ dir }) })),
        },
        { type: "separator" },
        CLOSE_ITEM,
      ],
    },
    EDIT_MENU,
    ...pageWindowMenus({}),
    settings,
    WINDOW_MENU,
  ];
}
