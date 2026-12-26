# Tovu architecture map

Start with the app that receives the action. Paths on this page start at the repository root.

| Entry point | What Tovu connects |
| --- | --- |
| [Website and server](server-and-routes.md) | [`apps/website/src/index.ts`](../../apps/website/src/index.ts) and [`apps/website/src/cli/commands/serve.ts`](../../apps/website/src/cli/commands/serve.ts) boot the site. [`apps/website/src/server/runtime/composition/app.ts`](../../apps/website/src/server/runtime/composition/app.ts) orders the Express middleware and routes. |
| [Admin](admin-app.md) | [`apps/admin/src/admin-root.tsx`](../../apps/admin/src/admin-root.tsx) mounts the operator app. [`apps/admin/src/App.tsx`](../../apps/admin/src/App.tsx) composes Jini's shell components with the site panels in [`apps/admin/src/panels.tsx`](../../apps/admin/src/panels.tsx). |
| [Site chat](ai-assistant.md) | [`apps/site-chat/src/loader-entry.ts`](../../apps/site-chat/src/loader-entry.ts) starts Jini's lazy loader. [`apps/site-chat/src/main.tsx`](../../apps/site-chat/src/main.tsx) mounts the React widget. [`apps/site-chat/src/site-assistant-transport.ts`](../../apps/site-chat/src/site-assistant-transport.ts) sends visitor turns to `/api/site-assistant/chat`. |
| [Desktop](desktop-app.md) | [`apps/desktop/src/main/index.ts`](../../apps/desktop/src/main/index.ts) binds Electron windows and site processes. [`apps/desktop/src/preload/preload.mts`](../../apps/desktop/src/preload/preload.mts) exposes operations to the shell mounted by [`apps/desktop/src/renderer/main.tsx`](../../apps/desktop/src/renderer/main.tsx). |

Use relative Markdown links for repository paths. To cite a named source export, append
`#export-NAME` to the source link. The citation check resolves these fragments as
exports. For example, the sidebar groups come from [`getNav`](../../apps/admin/src/nav.ts#export-getNav).

## Follow a request

- **Visitor page.** [`apps/website/src/server/runtime/composition/http-app/public-middleware.ts`](../../apps/website/src/server/runtime/composition/http-app/public-middleware.ts) applies the serving gate, redirects and [consent](security-and-auth.md). [`apps/website/src/server/inbound/public-http/routes/site/pages.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages.ts) dispatches to the [theme handlers](themes-and-rendering.md). [`apps/website/src/server/inbound/public-http/routes/site/pages/response.ts`](../../apps/website/src/server/inbound/public-http/routes/site/pages/response.ts) finishes the response with Jini CMS.
- **Admin action.** [`apps/website/src/server/runtime/composition/modules/core.ts`](../../apps/website/src/server/runtime/composition/modules/core.ts) installs authentication before protected operations. For a post edit, follow [`apps/website/src/server/runtime/composition/modules/content.ts`](../../apps/website/src/server/runtime/composition/modules/content.ts). For a tool call, follow the registry and executor in [`apps/website/src/assistant/admin-command-surface.ts`](../../apps/website/src/assistant/admin-command-surface.ts).

## Find the owner

[`packages/contracts/package.json`](../../packages/contracts/package.json) exports shared Tovu contracts, including [`packages/contracts/src/daemon-connection.ts`](../../packages/contracts/src/daemon-connection.ts) and [`packages/contracts/src/desktop-storage.ts`](../../packages/contracts/src/desktop-storage.ts). [`packages/sdk/src/index.ts`](../../packages/sdk/src/index.ts) defines the site plugin API. Tovu selects built-ins in [`apps/website/src/server/runtime/composition/built-in-plugin-sources.ts`](../../apps/website/src/server/runtime/composition/built-in-plugin-sources.ts). It binds site policy to Jini’s [plugin runtime](plugins.md) in [`apps/website/src/server/runtime/composition/plugin-runtime.ts`](../../apps/website/src/server/runtime/composition/plugin-runtime.ts).

The root [`package.json`](../../package.json) lists the Jini packages. Follow their imports at the binding you need. For example, [`apps/website/src/server/inbound/admin-http/admin-json-route-ports.ts`](../../apps/website/src/server/inbound/admin-http/admin-json-route-ports.ts) supplies site request data to `@jini-ai/http-kit`. To add an admin endpoint, start with that adapter and the owning route module. See [testing and CI](testing-and-ci.md) for runner selection.

## Locate a site's files

[`apps/website/src/platform/site-dir/site-root.ts`](../../apps/website/src/platform/site-dir/site-root.ts) resolves the selected site or `TOVU_SITE_DIR`. [`apps/website/src/server/runtime/composition/site-paths.ts`](../../apps/website/src/server/runtime/composition/site-paths.ts) resolves uploads, themes, plugins and exports. Check [database placement](database-and-migrations.md) before copying a site. [`apps/website/src/platform/site-dir/site-databases.ts`](../../apps/website/src/platform/site-dir/site-databases.ts) can place SQLite content and chat files outside the site directory. [`apps/website/src/server/runtime/composition/open-site-store.ts`](../../apps/website/src/server/runtime/composition/open-site-store.ts) also supports Postgres and PGlite.

## Glossary

| Term | Meaning |
| --- | --- |
| Site | A serving instance with content, presentation, and runtime configuration. |
| Workspace | The scope used by admin requests, credentials, and assistant tool admission. |
| Port | A contract owned by the feature that needs an operation. Composition injects an adapter. |
| Site plugin | An extension attached by the site host that contributes hooks or capabilities. |
| Agent plugin | An installable package that contributes assistant guidance, tools, or provider declarations. |
| Command surface | The registry, discovery view, and executor used to admit and run assistant tools. |

## Architecture documentation milestones

1. When a module changes, update its `__specs__` alongside behavior and tests. Keep inputs, permissions, persistence, and failure outcomes aligned with the entry point.
2. When a feature gains its first module spec, record the normal entry point and link the coverage that shows the supported behavior. Review high-risk authorization, data changes, and cross-process contracts first. See [testing and CI](testing-and-ci.md).
3. When a milestone changes a shared term or moves responsibility across an app or adapter boundary, update this glossary and the corresponding architecture guide in the same change.
