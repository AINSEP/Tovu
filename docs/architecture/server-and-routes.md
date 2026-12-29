# Server and routes

The website serves one site's APIs, admin app and public pages through Express. Start at [`apps/website/src/index.ts`](../../apps/website/src/index.ts). Paths below are relative to `apps/website/src/` unless marked otherwise.

## From boot to a listening site

1. [`index.ts`](../../apps/website/src/index.ts) reads the website environment, resolves the bind host and checks the on-disk schema. Follow [`server/runtime/boot/content-db-schema-guard.ts`](../../apps/website/src/server/runtime/boot/content-db-schema-guard.ts) for the refusal path. The CLI has its own entry in [`cli/commands/serve.ts`](../../apps/website/src/cli/commands/serve.ts). Check that entry before assuming the same host default.
2. For a persistent site, [`server/runtime/composition/deps.ts`](../../apps/website/src/server/runtime/composition/deps.ts) builds the repositories and services in `createSiteRouteDeps`. For `TOVU_DB=memory`, [`index.ts`](../../apps/website/src/index.ts) calls `createRouteDeps` in [`server/runtime/composition/app.ts`](../../apps/website/src/server/runtime/composition/app.ts) with seeded in-memory dependencies.
3. [`index.ts`](../../apps/website/src/index.ts) calls `prepareSiteHttpServing` and then `createServingApp`. The latter mounts the HTTP app and starts work such as outbox draining, trash sweeping and theme watching. It returns worker handles and shutdown callbacks. A test that calls only `createApp` skips that lifecycle. See [`server/runtime/composition/serving-app.ts`](../../apps/website/src/server/runtime/composition/serving-app.ts) and [`server/runtime/composition/app.ts`](../../apps/website/src/server/runtime/composition/app.ts).

**ADR difference.** The context section of repository file [`ADS-memory/reports/architecture/ADR-046-production-readiness-and-composition-hardening.md`](../../ADS-memory/reports/architecture/ADR-046-production-readiness-and-composition-hardening.md) names `createSqliteRouteDeps`. Follow `createSiteRouteDeps` in [`server/runtime/composition/deps.ts`](../../apps/website/src/server/runtime/composition/deps.ts) now. Storage selection happens in [`server/runtime/composition/open-site-store.ts`](../../apps/website/src/server/runtime/composition/open-site-store.ts).

## What sees a request first?

Read `createApp` in [`server/runtime/composition/app.ts`](../../apps/website/src/server/runtime/composition/app.ts) in order. It sets a site failure reporter on app and response locals. It then applies public middleware, registers plugin contributions and subscribes site events once per bus.

- **Early middleware.** [`server/runtime/composition/http-app/public-middleware.ts`](../../apps/website/src/server/runtime/composition/http-app/public-middleware.ts) mounts bearer share routes before request tracking. Ordinary traffic then passes through tracking, the site serving gate, security headers and the canonical host redirect. Preview, WebMCP, consent and analytics follow.
- **Body handling.** The same [`server/runtime/composition/http-app/public-middleware.ts`](../../apps/website/src/server/runtime/composition/http-app/public-middleware.ts) puts mail and commerce webhooks and the internal router ahead of public JSON parsing. Signatures need raw bytes. Session-gated requests defer parsing until authentication. See [`server/inbound/shared/json-body-parsers.ts`](../../apps/website/src/server/inbound/shared/json-body-parsers.ts).
- **Admin boundary.** [`server/runtime/composition/modules/core.ts`](../../apps/website/src/server/runtime/composition/modules/core.ts) registers operations and login, logout and current-user endpoints before mounting publish trust and the session guard on `/api/admin`. Moving login behind the guard would lock out new sessions. See [security and auth](security-and-auth.md).
- **Dispatch.** [`server/runtime/composition/app.ts`](../../apps/website/src/server/runtime/composition/app.ts) mounts core content, members and newsletter, admin system and feature modules, the assistant and admin data. It registers the admin SPA before the public site. Oversized bodies and closing error handlers follow, with separate handling for admin, API, internal and visitor requests.

## Trace a post read

For `GET /api/content/v1/workspaces/:workspaceId/posts/:slug`, start at [`server/runtime/composition/http-app/mount-core-content.ts`](../../apps/website/src/server/runtime/composition/http-app/mount-core-content.ts). It mounts the public read separately from the admin content module.

[`server/inbound/public-http/routes/content/posts/get-by-slug.ts`](../../apps/website/src/server/inbound/public-http/routes/content/posts/get-by-slug.ts) supplies the workspace, post repository and presentation reader to Jini's `contentPostGetRoute`. It binds the member cookie per request and delegates access decisions to `@jini-ai/user-management`. The JSON adapter in [`server/inbound/admin-http/admin-json-route-ports.ts`](../../apps/website/src/server/inbound/admin-http/admin-json-route-ports.ts) mounts the spec through `@jini-ai/http-kit`. For an HTML permalink, follow [themes and rendering](themes-and-rendering.md) instead.

For an admin write, follow `registerAdminPostCreateRoute` in [`server/runtime/composition/modules/posts.ts`](../../apps/website/src/server/runtime/composition/modules/posts.ts). Tovu mounts Jini's post creation spec with idempotency headers and a body limit. It passes the repository, plugin before-save hook, author accounts and outbox to Jini's `createPost`.

## Add a route

For a new admin content operation, follow the registrations in [`server/runtime/composition/modules/content.ts`](../../apps/website/src/server/runtime/composition/modules/content.ts). Bind the smallest dependency set with `mountAdminJsonRoute` in [`server/inbound/admin-http/admin-json-route-ports.ts`](../../apps/website/src/server/inbound/admin-http/admin-json-route-ports.ts). Put request-specific values in `requestDeps`. Register fixed paths before parameter matches, as the theme file routes do.

For a new public page endpoint, check [`server/runtime/composition/http-app/mount-public-site.ts`](../../apps/website/src/server/runtime/composition/http-app/mount-public-site.ts). It registers assets, previews, submissions and member pages before `registerSiteRoutes`. Test the specific URL and a normal page URL so the general page handler cannot hide the new endpoint.

## HTTP framework decision

Keep Express as the production adapter. If a Node server migration is
justified, evaluate Fastify first. Its Node-native request lifecycle and route
schemas offer a direct path to validation, response serialization, and OpenAPI.
Hono's Fetch API fits an edge-runtime target, which would also require replacing
the current Node listener and adapting existing streams.

Begin with one read-only JSON route behind the shared route registration
boundary. Use the same contract fixtures against Express and the candidate
adapter, covering status codes, error bodies, authentication, and proxy
handling. Keep the schemas independent of the adapter so they can be adopted
under Express first.

Before migrating writes or changing the default, demonstrate parity for
raw-body signature verification, multipart uploads, static assets, and
streaming responses with client disconnects. Compare latency and memory
under the same workload. Keep the Express entry point available for rollback
until the candidate passes those checks.

## JSON route schemas and OpenAPI generation

Use the shared HTTP adapter's route specification as the source of truth.
For each migrated JSON operation, declare schemas for path and query parameters,
the request body, and the actual serialized responses by status. Start with
one read-only operation whose wire behavior is covered by the OpenAPI contract
fixtures. Use Zod 4 for the canary and emit OpenAPI 3.1 schemas from those same
declarations. Keep the existing per-feature fragments until their operations
have migrated.

The shared mount should validate after authentication, workspace admission,
and body parsing, before calling the handler. Keep the existing client error
envelope. Validate responses after projection and before writing headers. Send a
correlated internal error on invalid output and keep the response data out of
diagnostic records. Validate without coercing output or silently dropping fields.
For raw uploads, signed webhooks, streams, and downloads, retain the existing
transport handling and document their content separately.

Generate the contract offline from declarations without booting the site.
Sort paths and methods for reproducible output, reject duplicate operation
IDs, and check the generated contract with the existing status and disclosure
checks. Add positive and negative request and response fixtures for the canary
before extending coverage. Shared validation and generation belong in the
HTTP adapter. The site supplies operation definitions and deployment metadata.

## Production site updates

The self-hosted runtime checks the configured release feed. A release can be available on a host that cannot install it. The assistant's update check reports install support from the same capability that registers the apply tool. The production admin can offer “Update to latest” once its installation provides that capability.

The existing update flow supplies the following contract for a production deployment adapter.

1. A site owner approves the exact target version in the visible approval card. The approved request acquires the site's operation lock, takes a restore point and rehearses the candidate migration on a copy. Any failed prerequisite stops the update before it reaches the deployment host.
2. The deployment supervisor accepts a prepared update durably and returns an operation ID. It binds that ID to the site, original and candidate release artifacts, and the approved backup. Retrying the handoff for the same prepared update returns the original operation ID. The supervisor owns the operation through application restart and keeps subsequent updates, restores and migrations from overlapping it.
3. The supervisor replaces the running release with the approved artifact and waits for readiness from the expected version. If deployment or readiness fails, it restores the recorded release and the update's backup, then verifies the restored site. A failed recovery records an incident and asks the operator to intervene.
4. The admin reads the pending or final result after reconnecting. The status response carries safe version, state and summary fields. Backup locations and deployment credentials stay with the host.

Production activation requires a deployment-platform adapter, a backup reference that survives application replacement, and a rehearsal runner for that platform. Verify those capabilities on a disposable installation by interrupting the application after durable acceptance and by failing the candidate health check after migration. The checks should observe one deployment attempt, the expected version after a healthy update, and both the prior version and its data after rollback.
