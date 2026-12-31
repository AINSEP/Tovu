import { AddPluginPanel } from "@jini-ai/admin/screens/plugins/AddPluginPanel";
import { interpolate, type Translate } from "@jini-ai/core/text";
import { Button, Dialog } from "@jini-ai/ui-kit/react";
import "@jini-ai/ui-kit/react/native/dialog.css";
import "@jini-ai/admin/shell/components/InstallTabCard/install-tab-card.css";

import type { ThemeBundlePlugin } from "./api/theme-bundles-api";
import type { ThemeBundleController } from "./hooks/use-theme-bundle.hooks";
import "./theme-bundle.css";

/** @file The review shown before switching to a theme that needs plugins. Markup only; see `use-theme-bundle.hooks.ts`. */

const CONFLICT_TEXT = {
  version: "Version {version} is installed, but this theme needs {range}.",
  taken: "{name} already does this job. Turn it off on the Plugins page first.",
  unusable: "This plugin has a problem. Open the Plugins page to see it.",
} as const;

/** What happens to one plugin, or what the person has to do about it. @complexity O(1). */
function pluginStatus({ plugin, canInstall, t }: { plugin: ThemeBundlePlugin; canInstall: boolean; t: Translate }): string {
  if (plugin.action === "present") return t("Already on");
  if (plugin.action === "enable") return t("Will be turned on");
  if (plugin.action === "conflict") {
    return interpolate({ template: t(CONFLICT_TEXT[plugin.conflict ?? "unusable"]), vars: { version: plugin.version ?? "", range: plugin.range, name: plugin.heldBy ?? "" } });
  }
  return canInstall ? t("Not installed yet. Add its file below.") : t("Not installed yet.");
}

const isSettled = ({ action }: ThemeBundlePlugin) => action === "present" || action === "enable";

export function ThemeBundleDialog({ controller, themeNames }: { controller: ThemeBundleController; themeNames: Record<string, string> }) {
  const { review, install, installUnavailable, error, busyTheme, confirm, cancel, t } = controller;
  if (!review) return null;
  const busy = busyTheme !== null;
  return (
    <Dialog open title={interpolate({ template: t("Turn on {name}?"), vars: { name: themeNames[review.themeId] ?? review.themeId } })}
      onClose={cancel} pending={busy} closeIcon closeLabel={t("Close")} className="theme-bundle" agentHandle="themes-bundle-dialog">
      <p className="theme-bundle__intro">{t("This theme works together with these plugins. Turning it on turns them on too.")}</p>
      <ul className="theme-bundle__plugins">
        {review.plugins.map((plugin) => (
          <li key={plugin.id} className="theme-bundle__plugin" data-settled={isSettled(plugin)}>
            <span className="theme-bundle__name">{plugin.name}</span>
            <span className="theme-bundle__status">{pluginStatus({ plugin, canInstall: install !== null, t })}</span>
          </li>
        ))}
      </ul>
      {install ? <AddPluginPanel controller={install} productName="Tovu" /> : null}
      {installUnavailable ? <p className="theme-bundle__intro">{t("This server does not accept plugin files, so the plugin has to be added another way.")}</p> : null}
      {error ? <p className="notice notice-error" role="alert">{error}</p> : null}
      <div className="theme-bundle__actions">
        <Button variant="secondary" onPress={cancel} disabled={busy} agentHandle="themes-bundle-cancel">{t("Keep current theme")}</Button>
        <Button variant="primary" onPress={() => void confirm()} disabled={!review.ready} pending={busy} agentHandle="themes-bundle-confirm">
          {busy ? t("Turning on…") : t("Turn on theme and plugins")}
        </Button>
      </div>
    </Dialog>
  );
}
