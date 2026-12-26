# Admin app

The admin is the React application for site operators. [`apps/admin/src/main.tsx`](../../apps/admin/src/main.tsx) starts it and installs browser error listeners. Paths below start at `apps/admin/src/` unless marked otherwise.

## From session to panel

1. [`admin-root.tsx`](../../apps/admin/src/admin-root.tsx) mounts the React root with query, UI, admin, user management and chat providers. `SessionApp` reads the session once above `App` and passes the result through an injected hook. The same identity scopes the comments queue.
2. [`App.hooks.ts`](../../apps/admin/src/App.hooks.ts) owns [`useAdminSession`](../../apps/admin/src/App.hooks.ts#export-useAdminSession). [`App.session.ts`](../../apps/admin/src/App.session.ts) handles the initial session promise, boot token exchange and permission refresh. It checks the session epoch before applying an asynchronous refresh. A late reply from a previous session must not overwrite the current permissions.
3. [`App.tsx`](../../apps/admin/src/App.tsx) defines the local `AdminShell` function. Jini supplies the sidebar, confirmation UI, router and shell hooks through `@jini-ai/admin`. Tovu composes those pieces with the login gate, site availability, content and assistant dock. Find the main pane, overlays and dock markup in [`App.chrome.tsx`](../../apps/admin/src/App.chrome.tsx).
4. [`App.tsx`](../../apps/admin/src/App.tsx) uses Jini's `matchRoute` against [`ADMIN_PANELS`](../../apps/admin/src/panels.tsx#export-ADMIN_PANELS) in [`panels.tsx`](../../apps/admin/src/panels.tsx). It checks access and passes the view, parameters and query to the panel renderer. [`panel-pages.ts`](../../apps/admin/src/panel-pages.ts) defines lazy imports. [`nav.ts`](../../apps/admin/src/nav.ts) builds sidebar groups from the same panel list.

## How hook injection works

Read a page editor route from the outside in.

- [`panels.tsx`](../../apps/admin/src/panels.tsx) selects the editor and passes `useWiredPageEditor` as `usePageEditorHook`, alongside keyboard and preview hooks.
- [`features/pages/PageEditor.tsx`](../../apps/admin/src/features/pages/PageEditor.tsx) calls Jini's `bindPageEditorHost` with hooks, components and dependencies. This is where Tovu chooses its editor, template modal, preview controls and URL helpers.
- [`features/pages/hooks/use-page-editor.hooks.ts`](../../apps/admin/src/features/pages/hooks/use-page-editor.hooks.ts) binds loading, invalidation, save, draft and navigation behavior through the shared hook binder and exports [`useBoundPageEditor`](../../apps/admin/src/features/pages/hooks/use-page-editor.hooks.ts#export-useBoundPageEditor). The wired hook takes the route slug and adds live content behavior to the returned controller.

For a new screen, pass the hook through the component's input contract and bind the production implementation at the panel or host. Tests can pass a controlled implementation there. Run `npm run check:hooks` at the repository root. [`development/scripts/check-hook-injection.mjs`](../../development/scripts/check-hook-injection.mjs) compares component and hook pairs with [`development/hook-injection-debt.json`](../../development/hook-injection-debt.json).

## Add a panel or change its appearance

Add the screen export in [`panel-pages.ts`](../../apps/admin/src/panel-pages.ts) and its route, navigation metadata, access requirements and render callback in [`panels.tsx`](../../apps/admin/src/panels.tsx). Give [`nav.ts`](../../apps/admin/src/nav.ts) paths relative to the admin base. Test a direct URL as well as the sidebar link. Hiding a link does not authorize a request. See [`App.tsx`](../../apps/admin/src/App.tsx) and [server authentication](security-and-auth.md).

For colors, [`admin-themes/registry.ts`](../../apps/admin/src/admin-themes/registry.ts) lists the installed themes. [`admin-themes/apply.ts`](../../apps/admin/src/admin-themes/apply.ts) selects the theme and scheme on the root element. Local storage provides a first-paint hint. The settings ledger owns the choice. Keep shared widget aliases in [`styles/admin-theme-bridge.css`](../../apps/admin/src/styles/admin-theme-bridge.css).

For motion, [`styles.css`](../../apps/admin/src/styles.css) imports the kUInetic fallbacks in [`styles/kuinetic-tokens.css`](../../apps/admin/src/styles/kuinetic-tokens.css) and the rules in [`styles/kuinetic-base.css`](../../apps/admin/src/styles/kuinetic-base.css). Follow the theme card's use of a local `--kui-lift-duration` with a `--tovu-kui-duration-fast` fallback. Scope rules to host classes so editor content keeps its own animation attributes. Check reduced motion and print. The toast exit duration also has to match Jini's unmount timer.
