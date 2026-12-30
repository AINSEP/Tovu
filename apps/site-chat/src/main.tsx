import { useState, type ReactNode } from "react";
import { KitErrorBoundary } from "@jini-ai/ui";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { mintToolErrorId } from "@jini-ai/core/errors/error-id";
import { createErrorReporter, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
import { createRoot, type Root } from "react-dom/client";

import { installRemixIconOverride } from "./remixicon-override";
import { UiKitProvider } from "@jini-ai/ui/react-kit";
import { uiKit } from "./jini-kits";
import { ChatSurfacesProvider } from "@jini-ai/chat/react";
import { chatSurfaces } from "./jini-surfaces";
import { SiteAssistantWidget } from "./SiteAssistantWidget";
import "./widget.css";

// Must run before `SiteAssistantWidget` ever renders a `RemixIcon` — see `remixicon-override.ts`'s
// header for why the package's own default icon-font loader is dead in this bundle's `iife` build.
installRemixIconOverride();

/**
 * @file Self-mounting entry point for the public site chat bundle (ADR-054 Task 2/3).
 *
 * Built in `lib`/`iife` mode (`vite.config.ts`) into one `dist/site-assistant.js` a themed page
 * loads with `<script defer src="...">`. There is no host code calling an exported `init()` — the
 * IIFE runs itself the moment it executes, which is the whole point of choosing this format: the
 * renderer injecting the script tag (`src/server/http/site/render.ts`, Task 3) doesn't need to know
 * anything about this bundle's internals beyond "load this file."
 *
 * `MOUNT_ID` must match `render.ts`'s injected `<div id="...">` — kept as a literal string in both
 * files rather than a shared import (this is a standalone Vite app; `render.ts` is not) with a
 * comment at each site pointing at the other, since a real shared constant would require exporting
 * across the app boundary this bundle is deliberately isolated behind.
 */
const MOUNT_ID = "tovu-site-assistant-root";

const WIDGET_RENDER_OPERATION = "site-chat.widget.render";
const siteChatReporter = createErrorReporter({
  ids: { newId: () => mintToolErrorId({
    randomHex: ({ bytes }) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)),
      byte => byte.toString(16).padStart(2, "0")).join(""),
  }) },
  clock: { nowMs: () => Date.now() },
  logger: createJsonConsoleLogger({ event: "site-chat" }, { prefix: "[site-chat]" }),
  catalog: createErrorCatalog({ sentences: [], scopes: [] }),
  versions: { app: "site-chat", jini: "unavailable" },
  // The widget has no admitted visitor error transport.
  observability: { reportError: () => false },
});

function WidgetRecovery(
  { reporter }: { reporter: Pick<ErrorReporter, "record"> },
  _optional = {},
): ReactNode {
  const [reference, setReference] = useState<string>();
  const onError = (): void => {
    // A thrown value may quote the transcript. Record only the fixed render diagnosis.
    const { errorId } = reporter.record({
      error: "Site chat widget render failed.", operation: WIDGET_RENDER_OPERATION, step: WIDGET_RENDER_OPERATION,
    }, { tracker: "skip" });
    setReference(errorId);
  };
  const title = reference ? `Site chat could not open. Reference ${reference}.` : "Site chat could not open.";
  return (
    <>
      {/* The mount is at the end of the page. Keep the failure in sight of the floating launcher. */}
      <style>{`
        #${MOUNT_ID} > .jini-kit-error {
          position: fixed;
          inset-inline-end: 16px;
          bottom: 16px;
          z-index: 2147483000;
          box-sizing: border-box;
          max-inline-size: min(24rem, calc(100vw - 32px));
          padding: 16px;
          border: 1px solid #bbb;
          border-radius: 12px;
          color: #222;
          background: #fff;
          font: 1rem/1.5 system-ui, sans-serif;
        }
      `}</style>
      <KitErrorBoundary onError={onError} title={title}>
        <UiKitProvider kit={uiKit}>
          <ChatSurfacesProvider surfaces={chatSurfaces}><SiteAssistantWidget /></ChatSurfacesProvider>
        </UiKitProvider>
      </KitErrorBoundary>
    </>
  );
}

/** Mount the widget into the page root (creating one if absent).
 * @returns the React root, so a host (or a test) can unmount it. */
export function mount(
  { document: page = document, createRoot: renderRoot = createRoot }: { document?: Document; createRoot?: typeof createRoot } = {},
  { reporter = siteChatReporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): Root {
  let el = page.getElementById(MOUNT_ID);
  if (!el) {
    // Defensive, not the expected path: `render.ts` injects this element itself, ahead of this
    // `defer`red script, on every real page. Created here too so the widget still renders (e.g.
    // this bundle loaded directly against a page that doesn't inject the mount node) rather than
    // silently doing nothing.
    el = page.createElement("div");
    el.id = MOUNT_ID;
    page.body.appendChild(el);
  }
  // React's default caught-error logging can include visitor text. The widget boundary owns it.
  const root = renderRoot(el, { onCaughtError: () => {} });
  root.render(<WidgetRecovery reporter={reporter} />);
  return root;
}

/** The root this bundle mounted when it loaded. */
export const mountedRoot = mount();
