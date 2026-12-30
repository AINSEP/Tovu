import type { CSSProperties, KeyboardEvent } from "react";
import type { SettingsThemeChoice } from "@jini-ai/ui";

import { agentHandle } from "@jini-ai/core/agent-handles";
import { distinctRowNames } from "@/lib/distinct-row-names";
import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { resolveAdminThemeDocument } from "../../admin-themes/apply";
import { ADMIN_THEMES, findAdminTheme, type AdminThemeManifest, type AdminThemeScheme } from "../../admin-themes/registry";
import { useAdminThemePicker, useAdminThemeState, type AdminThemeDocumentEnv, type AdminThemePort } from "../../admin-themes/use-admin-theme.hooks";
import { t } from "./admin-themes-i18n";
import { interpolate } from '@jini-ai/core/text';
import "./admin-themes.css";

/**
 * @file Admin UI theme cards and its Appearance tab's compact scheme control.
 * A click repaints the admin at once; the choice is
 * saved per operator. Site (public) themes are a separate screen and are never touched here.
 */

const SCHEME_OPTIONS: readonly { value: SettingsThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/** "system" needs both schemes; an explicit scheme needs that one. */
function schemeOptionAvailable({ theme, value }: { theme: AdminThemeManifest; value: SettingsThemeChoice }, _optional: object): boolean {
  return value === "system" ? theme.schemes.includes("light") && theme.schemes.includes("dark") : theme.schemes.includes(value);
}

/** Card previews resolve "system" against the same media port the picker paints with: the injected
 *  `env`'s when one is given, otherwise the browser's. No `typeof window` guard: without `env` the
 *  picker already reads `document.documentElement` during this same render, so a window-less
 *  (non-browser) render never gets this far. */
function previewMatchMedia({ env }: { env: AdminThemeDocumentEnv | undefined }, _options: Record<string, never> = {}) {
  if (env) return env.matchMedia;
  return typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined;
}

function ThemeSwatch({ theme, scheme }: { theme: AdminThemeManifest; scheme: AdminThemeScheme }) {
  const swatch = theme.preview[scheme] ?? theme.preview[theme.schemes[0] ?? "light"];
  if (!swatch) return null;
  const style = {
    "--swatch-bg": swatch.bg,
    "--swatch-surface": swatch.surface,
    "--swatch-text": swatch.text,
    "--swatch-accent": swatch.accent,
    "--swatch-border": swatch.border,
  } as CSSProperties;
  return (
    <span className="admin-theme-swatch" style={style} aria-hidden="true" data-scheme={scheme}>
      <span className="admin-theme-swatch-rail" />
      <span className="admin-theme-swatch-panel">
        <span className="admin-theme-swatch-line" />
        <span className="admin-theme-swatch-line is-short" />
        <span className="admin-theme-swatch-accent" />
      </span>
    </span>
  );
}

/** Radio buttons use roving focus and arrow-key selection. Disabled options are skipped. */
function handleRadioArrows(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled')];
  const index = radios.findIndex((radio) => radio === event.target);
  if (index === -1) return;
  event.preventDefault();
  const next = radios[(index + step + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

function ThemeLoadState({ locale, picker }: { locale: string; picker: ReturnType<typeof useAdminThemePicker> }) {
  if (picker.ready) return null;
  const failure = picker.loadFailure;
  if (!failure) return <p role="status">{t({ locale, key: "Loading…" })}</p>;
  return (
    <div>
      <p className="form-error" role="alert">{t({ locale, key: "Couldn't load theme settings." })}</p>
      <button type="button" className="btn" disabled={failure.retrying} onClick={failure.retry}>{t({ locale, key: "Try again" })}</button>
    </div>
  );
}

/** Appearance reuses the picker so scheme preview, persistence and rollback have one owner. */
export function AdminThemeSchemeControl({ port, env, hooks = { useAdminLocale, useAdminThemePicker } }: { port?: AdminThemePort; env?: AdminThemeDocumentEnv; hooks?: { useAdminLocale: typeof useAdminLocale; useAdminThemePicker: typeof useAdminThemePicker }; } = {}) {
  const locale = hooks.useAdminLocale();
  const picker = hooks.useAdminThemePicker({}, { port, env });
  const activeTheme = findAdminTheme({ id: picker.themeId ?? "" });
  // A theme change can leave the saved scheme disabled. Keep Tab on an available option.
  const tabStop = picker.preference && schemeOptionAvailable({ theme: activeTheme, value: picker.preference }, {})
    ? picker.preference : activeTheme.schemes[0];
  return (
    <div className="jini-field">
      <span className="jini-field-label">{t({ locale, key: "Color scheme" })}</span>
      <ThemeLoadState locale={locale} picker={picker} />
      <div className="segmented admin-themes-scheme" role="radiogroup" aria-label={t({ locale, key: "Color scheme" })} onKeyDown={handleRadioArrows}>
        {SCHEME_OPTIONS.map((option) => {
          const checked = picker.preference === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={option.value === tabStop ? 0 : -1}
              className={checked ? "is-active" : undefined}
              disabled={!picker.ready || !schemeOptionAvailable({ theme: activeTheme, value: option.value }, {})}
              onClick={() => picker.selectPreference({ preference: option.value })}
              {...agentHandle({ handle: `admin-themes-scheme-${option.value}` }, { role: "button", label: `${option.label} color scheme` })}
            >
              {t({ locale, key: option.label })}
            </button>
          );
        })}
      </div>
      {picker.error ? (
        <p className="form-error" role="alert">
          {interpolate({ template: t({ locale, key: "Couldn't save the theme: {error}" }), vars: { error: picker.error } })}
        </p>
      ) : null}
    </div>
  );
}

/** Flip the painted scheme, including when Appearance is following the system setting. */
export function AdminThemeSchemeToggle({ useAdminLocaleHook = useAdminLocale, useAdminThemePickerHook = useAdminThemePicker, useAdminThemeStateHook = useAdminThemeState, port, env }: { port?: AdminThemePort; env?: AdminThemeDocumentEnv } & { useAdminLocaleHook?: typeof useAdminLocale; useAdminThemePickerHook?: typeof useAdminThemePicker; useAdminThemeStateHook?: typeof useAdminThemeState } = {}) {
  const locale = useAdminLocaleHook();
  const picker = useAdminThemePickerHook({}, { port, env });
  const { scheme } = useAdminThemeStateHook({}, { root: env?.root });
  const { dark, next, canSwitch } = schemeToggleState({ scheme, picker });
  return (
    <>
      {picker.error && <span className="form-error" role="alert">
        {interpolate({ template: t({ locale, key: "Couldn't save the theme: {error}" }), vars: { error: picker.error } })}
      </span>}
      <button
        type="button"
        className="admin-topbar-toggle admin-topbar-scheme"
        aria-label={t({ locale, key: "Dark" })}
        aria-pressed={dark}
        title={t({ locale, key: dark ? "Light" : "Dark" })}
        disabled={!canSwitch}
        onClick={() => picker.selectPreference({ preference: next })}
      >
        <SchemeIcon dark={dark} />
      </button>
    </>
  );
}

/** Which scheme the toggle flips to, and whether the saved theme offers it. */
function schemeToggleState({ scheme, picker }: { scheme: string; picker: { ready: boolean; themeId?: string | null } }) {
  const dark = scheme === "dark";
  const next = dark ? "light" : "dark";
  const theme = findAdminTheme({ id: picker.themeId ?? "" });
  return { dark, next, canSwitch: picker.ready && theme.schemes.includes(next) } as const;
}

/** A sun while dark (the way back to light), a moon otherwise. */
function SchemeIcon({ dark }: { dark: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
      {dark
        ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
        : <path d="M20.5 15.1A9 9 0 0 1 8.9 3.5 9 9 0 1 0 20.5 15.1Z" />}
    </svg>
  );
}

/** `themes` defaults to the installed registry; a host (or test) can pass its own manifests. */
export function AdminThemes({ port, env, themes = ADMIN_THEMES, hooks = { useAdminLocale, useAdminThemePicker } }: { port?: AdminThemePort; env?: AdminThemeDocumentEnv; themes?: readonly AdminThemeManifest[]; hooks?: { useAdminLocale: typeof useAdminLocale; useAdminThemePicker: typeof useAdminThemePicker }; } = {}) {
  const locale = hooks.useAdminLocale();
  const picker = hooks.useAdminThemePicker({}, { port, env });
  const activeTheme = findAdminTheme({ id: picker.themeId ?? "" }, { themes });
  const matchMedia = previewMatchMedia({ env });
  const rowNames = distinctRowNames({ rows: themes });
  return (
    <div className="page admin-themes-page">
      <div className="page-header">
        <div className="page-header-text">
          <p className="page-kicker">{t({ locale, key: "Studio" })}</p>
          <h1 className="page-title">{t({ locale, key: "Admin Themes" })}</h1>
          <p className="page-description">{t({ locale, key: "How the admin looks to you." })}</p>
        </div>
      </div>
      {picker.error ? (
        <p className="form-error" role="alert">
          {interpolate({ template: t({ locale, key: "Couldn't save the theme: {error}" }), vars: { error: picker.error } })}
        </p>
      ) : null}
      <ThemeLoadState locale={locale} picker={picker} />
      <div className="theme-grid admin-themes-grid" role="radiogroup" aria-label={t({ locale, key: "Admin Themes" })} onKeyDown={handleRadioArrows}>
        {themes.map((theme) => {
          const active = picker.ready && theme.id === activeTheme.id;
          const rowName = rowNames.get(theme.id);
          const { scheme } = resolveAdminThemeDocument({ choice: { themeId: theme.id, preference: picker.preference ?? "light" } }, { matchMedia, themes });
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-label={rowName === theme.name ? undefined : rowName}
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              disabled={!picker.ready}
              className={`theme-card admin-theme-card${active ? " active" : ""}`}
              onClick={() => picker.selectTheme({ themeId: theme.id })}
              {...agentHandle({ handle: `admin-themes-card-${theme.id}` }, { role: "button", label: `${theme.name} admin theme` })}
            >
              <ThemeSwatch theme={theme} scheme={scheme} />
              <span className="admin-theme-card-title">
                <span className="admin-theme-card-name">{theme.name}</span>
                {active ? <span className="admin-theme-card-badge">{t({ locale, key: "Active" })}</span> : null}
              </span>
              <span className="admin-theme-card-schemes">{theme.schemes.map((value) => t({ locale, key: value === "dark" ? "Dark" : "Light" })).join(" · ")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
