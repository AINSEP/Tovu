# Security and auth

The website separates operator credentials, site secrets and visitor consent. Start at [`apps/website/src/server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts) and [`apps/website/src/server/inbound/public-http/middleware/site-cookie-consent.ts`](../../apps/website/src/server/inbound/public-http/middleware/site-cookie-consent.ts). Paths below start at `apps/website/src/` unless marked otherwise.

## Which token is this?

| Credential | Where it goes |
| --- | --- |
| Site boot token | [`cli/program.ts`](../../apps/website/src/cli/program.ts) exposes `--emit-boot-token`. After binding, [`cli/commands/serve-listen.ts`](../../apps/website/src/cli/commands/serve-listen.ts) writes a single-use token to stdout before the ready line. [`features/identity/boot-session-token-binding.ts`](../../apps/website/src/features/identity/boot-session-token-binding.ts) shares one Jini mint and redemption store. |
| Operator session | [`server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts) sets `tovu_session` with HttpOnly, Secure and strict SameSite. Local sign-in can use a port-specific cookie. Logout revokes the presented sessions and clears cookies. |
| API key | `currentCredential` in [`server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts) tries a valid operator session first, then an Authorization credential scoped to the workspace. A member principal cannot enter as an operator. |
| Site encryption key | [`features/webhooks/site-key-read-bindings.ts`](../../apps/website/src/features/webhooks/site-key-read-bindings.ts) defines `TOVU_SITE_KEY`, key file locations and metadata fields. [`server/runtime/composition/site-key-write-bindings.ts`](../../apps/website/src/server/runtime/composition/site-key-write-bindings.ts) wires the key-dependent data scan into key creation. [`server/runtime/composition/site-deps/site-keys-members.ts`](../../apps/website/src/server/runtime/composition/site-deps/site-keys-members.ts) supplies keyring sources. This key cannot establish an admin session. |

## Owner sign-in

[`server/runtime/composition/modules/core.ts`](../../apps/website/src/server/runtime/composition/modules/core.ts) registers login before the admin guard. [`server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts) binds Jini's password and MFA routes, login rate limiting, session creation and owner recovery. The guarded path checks publish trust before ordinary session authentication. The session middleware returns 401 for missing credentials and parses protected JSON after admission.

For a launcher exchange, repository file [`apps/desktop/src/desktop-auth.ts`](../../apps/desktop/src/desktop-auth.ts) uses a site-specific Electron session and a loopback URL for `/api/admin/v1/auth/boot-session`. A rejected token leaves the ordinary sign-in screen available. In the browser, [`apps/admin/src/App.session.ts`](../../apps/admin/src/App.session.ts) at the root consumes a boot fragment once and reads the current user. Its initial read survives React effect replay.

Local owner sign-in has additional checks. [`server/runtime/boot/local-owner-signin.ts`](../../apps/website/src/server/runtime/boot/local-owner-signin.ts) evaluates the dev or desktop launch, deployment signals, listener and public origin. It checks Host, Origin and fetch metadata and rejects forwarded requests. [`server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts) supplies socket loopback status and the desktop capability header. Desktop bootstrap also checks the launcher parent and capability in [`server/runtime/boot/local-owner-signin.ts`](../../apps/website/src/server/runtime/boot/local-owner-signin.ts).

To add a protected operation, register it in a module mounted after the guard in [`server/runtime/composition/modules/core.ts`](../../apps/website/src/server/runtime/composition/modules/core.ts). See [`server/runtime/composition/http-app/mount-core-content.ts`](../../apps/website/src/server/runtime/composition/http-app/mount-core-content.ts) for an example. Use the route authorization ports in [`server/inbound/admin-http/admin-request-ports.ts`](../../apps/website/src/server/inbound/admin-http/admin-request-ports.ts). For session-only actions, follow `rejectUnlessSessionCredential` in [`server/inbound/admin-http/dev-auth.ts`](../../apps/website/src/server/inbound/admin-http/dev-auth.ts). A populated principal alone cannot distinguish a browser session from a machine credential.

## Consent and trackers

1. [`server/runtime/composition/http-app/public-middleware.ts`](../../apps/website/src/server/runtime/composition/http-app/public-middleware.ts) applies cookie consent before browser analytics. Consent audit renders skip the runtime. [`server/inbound/public-http/middleware/site-cookie-consent.ts`](../../apps/website/src/server/inbound/public-http/middleware/site-cookie-consent.ts) binds Jini's runtime to `/_consent`, its loader, plugin routes, receipts and document assets.
2. [`server/runtime/composition/browser-analytics-http.ts`](../../apps/website/src/server/runtime/composition/browser-analytics-http.ts) routes contributions under `/_jini/browser-analytics`. For non-GET collection it checks same origin and rate limits by client IP. Generic site collection requires full visitor analytics consent. Admin collection needs a session and the workspace telemetry setting. A policy refusal returns 403 and a rate refusal returns 429.
3. [`server/runtime/composition/provider-plugins.ts`](../../apps/website/src/server/runtime/composition/provider-plugins.ts) builds separate site and visitor trackers. Site analytics use consent guards. Optional install-level product telemetry has a separate scope. Browser contributions carry a revision derived from the inventory.

To add browser analytics, supply a provider contribution for the intended surface in [`server/runtime/composition/provider-plugins.ts`](../../apps/website/src/server/runtime/composition/provider-plugins.ts). Use the consent adapter for anonymous collection. Check refused consent and an API-key-only admin request against `collectionAllowed` in [`server/runtime/composition/browser-analytics-http.ts`](../../apps/website/src/server/runtime/composition/browser-analytics-http.ts).

## Public comment moderation

Apply this policy on sites that accept public comments. Hold comments for review where the site uses premoderation. Approve comments that meet the site's participation rules. Keep spam, threats, targeted harassment, and private personal information out of public view. Route credible threats and unlawful material to the designated site operator for escalation.

Use the comment moderation queue for review and the existing moderation history to record the action and its reason. Use a short categorical reason and avoid copying sensitive details into notes. Keep queue and history access limited to authorized staff. Review disputed decisions before restoring material and follow the site's retention and deletion policy when handling a removal request.

Turning off public comments stops public participation. Stored comments and moderation records remain available to authorized staff.
