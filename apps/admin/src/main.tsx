import ReactDOM from "react-dom/client";
// Settings-dialog chrome stylesheet: loaded from the host entry (not from individual screens) so it
// keeps its place ahead of every feature stylesheet in the cascade.
import "@jini-ai/ui/settings-dialog.css";
import "@jini-ai/ui/load-failure.css";
import { mountAdminRoot } from "./admin-root";
import { FetchQueryProvider } from "./lib/fetch-query/provider";
import { redirectLegacyHashUrl } from "@jini-ai/admin/shell/lib/router";
import { bindShellFailureLogger } from "@jini-ai/admin/shell/lib/shell-failure-log";
import { adminLogger } from "./lib/shell-collaborators";
import { adminTelemetry } from "./lib/browser-telemetry";
import { installBrowserErrorListeners } from "@jini-ai/admin/browser";
import remixiconCss from "@jini-ai/ui/remixicon.css?inline";
import "./styles.css";
import "./styles/forms.css";
import "./styles/editor.css";
import "./styles/pages.css";
// The media edit dialog's close button. Loaded ahead of the host's own media rules, which win.
import "@jini-ai/admin/screens/media/media.css";
import "./styles/media.css";
import "./styles/library.css";
import "./integrations/jini-admin/jini-media.css";
import "./styles/source-control.css";
import "./styles/access-tokens.css";
import "./styles/site-key.css";
import "./styles/settings.css";
import "./styles/external-mcp-tool-picker.css";
import "./styles/seo.css";
import "./styles/sites-settings.css";
import "./styles/site-transfer.css";
import "./styles/site-publish.css";
import "./features/publish-content/publish-content.css";

// `@jini-ai/ui`'s `RemixIcon` component loads its default webfont/CSS itself, but it does so via
// `new URL('./remixicon.css', import.meta.url)` + a runtime `<link>` injection rather than a
// static `import` — Vite treats that as an opaque asset reference (like an image), copying the
// CSS verbatim without resolving the `url(./remixicon.woff2)` inside it, so the font itself never
// makes it into the build. A plain `?inline` import runs the file through Vite's real CSS
// pipeline instead: the nested font `url()` gets resolved, hashed, and emitted alongside the rest
// of the build's assets, and we get the fully-processed CSS text back as a string.
//
// We inject it ourselves as a `<style data-jini-remixicon>` tag — the exact override marker
// `RemixIcon`'s own `ensureRemixIconStylesheet()` checks for before loading its (broken-in-this-
// bundler) default — so the package's own runtime injection never fires. Must run before the
// first `RemixIcon` mounts, hence top-level here rather than inside a component.
const remixiconStyle = document.createElement("style");
remixiconStyle.setAttribute("data-jini-remixicon", "");
remixiconStyle.textContent = remixiconCss;
document.head.appendChild(remixiconStyle);

// The admin's own errors go to the server's telemetry route (no vendor code here): window-level
// errors and rejections. The React mount owns render incidents and recovery.
installBrowserErrorListeners({ target: window, telemetry: adminTelemetry });
// The shell buses report a throwing subscriber here (Jini writes no console output of its own).
bindShellFailureLogger({ logger: adminLogger });

// Before the first render, so `App` never parses a URL that is about to change under it: an
// existing `/admin/#/section/settings` bookmark becomes `/admin/settings` in place.
redirectLegacyHashUrl();

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("admin app root element is missing");
const { tovuGuestRecovery } = window as Window & {
  tovuGuestRecovery?: NonNullable<Parameters<typeof mountAdminRoot>[1]>["guestRecovery"];
};
export const adminRoot = mountAdminRoot({
  element: rootElement,
  createRoot: ReactDOM.createRoot,
  queryProvider: FetchQueryProvider,
}, { guestRecovery: tovuGuestRecovery });
