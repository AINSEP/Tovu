/**
 * @file Shared `EgressPolicy` values (ADR-038) for outbound HTTPS calls this process does not fully
 * control the far end of (a mail provider's API host, an operator-typed custom-credential base
 * URL, an assistant-supplied image URL). {@link SINGLE_HOP_HTTPS_EGRESS_POLICY} is the original,
 * narrowest shape — a fixed-method call with no legitimate reason to ever follow a redirect.
 * {@link MEDIA_IMPORT_EGRESS_POLICY} and {@link CUSTOM_CREDENTIALS_EGRESS_POLICY} both widen exactly
 * one property of it (redirects) for a call shape that turned out to need them — see each policy's
 * own doc for why its consumer could not simply keep using the shared one.
 *
 * Shared named policies give each call shape one hardening point, preventing timeout,
 * response-cap and address-guard drift across composition roots.
 *
 * NOT a claim that every outbound-call site in this codebase should use one shared policy — a
 * consumer with genuinely different needs still authors its own `EgressPolicy` literal, as all three
 * exports below demonstrate. This module exists only for a shape multiple real call sites converge
 * on, not as a place every call site is expected to fit.
 *
 * Exported directly (not through `index.ts`'s barrel, which is deliberately types-only — see that
 * file's own header) because this is a concrete value only a composition root should reach for, the
 * same way `client.ts`'s `createDefaultHttpClient` is itself imported directly rather than through
 * the barrel.
 *
 * Architectural role: `platform/http` Tier-2 library, composition-root-facing. No dependencies
 * beyond its own package's `EgressPolicy` type.
 */
import type { EgressPolicy } from "./ports.js";

/**
 * Fixed-method mail API HTTPS calls: private/loopback addresses are denied, no redirect
 * is followed, and connect time/response size are bounded. Consumers that legitimately
 * need redirects use their own policies below rather than relaxing the mailer boundary.
 */
export const SINGLE_HOP_HTTPS_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https"],
  denyPrivateAddresses: true,
  devHostAllowlist: [],
  maxRedirects: 0,
  connectTimeoutMs: 10_000,
  maxResponseBytes: 1_000_000,
  maxDecompressedBytes: 1_000_000,
};

/**
 * {@link MEDIA_IMPORT_EGRESS_POLICY}'s response cap — the transport-level BACKSTOP, deliberately set
 * ABOVE every accept limit a media import can have: the 500 MB video cap
 * (`features/media-import`'s `MEDIA_IMPORT_MAX_BYTES`, i.e. `VIDEO_UPLOAD_LIMIT_BYTES`; 512 MiB here
 * is 12 MiB over it). `fetchImage` forwards the CALLER's own limit as the per-request cap
 * (`min(request cap, this)` in the guarded client), so the limit that actually fires is the
 * caller's and its refusal names the right number; this value only bounds a caller that sets none.
 *
 * It is NOT merely "a number that may drift": a backstop BELOW an accept limit silently lowers that
 * limit and mislabels it. At 60 MiB it clipped a 78 MB Wix mp4 and the refusal said "exceeds the
 * 524288000-byte import limit" — the 500 MB number — for a file well under it (2026-12-07). Keep
 * this strictly above `MEDIA_IMPORT_MAX_BYTES`; `features/media-import/__tests__/large-video-backstop.test.ts`
 * pins that relation.
 *
 * This file deliberately does not import the feature's value to keep them so — `platform/**` is a
 * Tier-2 library and may not depend on `features/**` (`.dependency-cruiser.mjs`) — hence a plain
 * constant and that test. A body whose BYTES a cap clips arrives flagged `bodyBytesTruncated`
 * (`client.ts`'s `capResponse`), and the feature refuses that outright rather than persisting a
 * corrupt file, so no cap here can produce a silently truncated asset. The byte half's own flag, not
 * the shared `bodyTruncated`: that one is the OR of both body shapes, and a lossy text decode of a
 * large binary crosses a cap long before the bytes do (2026-09-06, MI-01) — which is also why
 * `fetchImage` asks for `bodyAs: "bytes"`.
 */
const MEDIA_IMPORT_MAX_RESPONSE_BYTES = 512 * 1024 * 1024;

/**
 * A single HTTPS GET fetching an IMAGE FILE from a URL the ASSISTANT supplied — today only
 * `features/media-import`'s `media_import_from_url`. Deliberately its own policy rather than a reuse
 * of {@link SINGLE_HOP_HTTPS_EGRESS_POLICY}, because this call shape differs from that one on three
 * axes that all matter, and this module's own header says a consumer with genuinely different needs
 * authors its own literal rather than widening the shared one (widening
 * `SINGLE_HOP_HTTPS_EGRESS_POLICY`'s caps would silently relax the mailer and
 * `custom_credential_make_request` paths too — the exact coupling that file exists to prevent):
 *
 * 1. **Redirects are expected, not suspicious.** A generated-image URL from an external MCP server
 *    is a CDN/object-store link (CloudFront, S3, a signed vendor URL), and those redirect as a
 *    matter of course. `maxRedirects: 0` would simply not work. Following up to three is safe here
 *    specifically because `client.ts`'s `sendWithPolicy` re-runs the FULL guard on every hop —
 *    scheme check, DNS resolution, address classification, re-pinning — so hop 3 is checked exactly
 *    as hop 0 was; a redirect to `169.254.169.254` or `127.0.0.1` is rejected at the hop that
 *    introduces it, not merely at the URL the caller typed. This is the property that makes an
 *    agent-supplied URL safe to follow at all.
 * 2. **The response is a file, not a JSON envelope.** 1 MB would reject the overwhelming majority of
 *    real images (the incident that motivated this tool involved a 3.29 MB 2048x1152 PNG). The cap
 *    here is {@link MEDIA_IMPORT_MAX_RESPONSE_BYTES} (512 MiB, just above the 500 MB video limit
 *    `features/media-import` accepts, 2026-12-07; it was 60 MiB, which clipped legitimate videos) —
 *    slightly above what that feature will itself accept, so the caller's own limit is what a
 *    request hits first and the policy cap only ever fires as a backstop. Either way the bytes are
 *    never silently truncated into a corrupt file: `client.ts` flags `bodyBytesTruncated`, and the
 *    feature refuses a byte-truncated response outright.
 * 3. **A file download is slower than an API call.** 10 s is a realistic timeout for a JSON endpoint
 *    and an unrealistic one for a multi-megabyte transfer from a cold CDN edge.
 *
 * Everything that makes the shared policy safe is unchanged and non-negotiable here: HTTPS only, and
 * `denyPrivateAddresses` with an EMPTY `devHostAllowlist` — no loopback, no RFC1918, no CGNAT, no
 * link-local, no cloud metadata, on any hop.
 */
export const MEDIA_IMPORT_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https"],
  denyPrivateAddresses: true,
  devHostAllowlist: [],
  maxRedirects: 3,
  connectTimeoutMs: 20_000,
  maxResponseBytes: MEDIA_IMPORT_MAX_RESPONSE_BYTES,
  maxDecompressedBytes: MEDIA_IMPORT_MAX_RESPONSE_BYTES,
};

/**
 * `features/custom-credentials`'s own policy for `custom_credential_verify`/
 * `custom_credential_make_request` — an authenticated call through a saved credential
 * (`my-host`, `github`, ...) to its own operator-typed `baseUrl`. Differs from
 * {@link SINGLE_HOP_HTTPS_EGRESS_POLICY} on exactly ONE axis, `maxRedirects` (everything else about
 * the call shape — a small JSON/text response, API-call-speed timeout — is unchanged, which is why
 * this is not a variant of {@link MEDIA_IMPORT_EGRESS_POLICY} either: that policy differs on THREE
 * axes because it fetches a multi-megabyte file, this one fetches neither more nor slower data than
 * before, only from one extra hop).
 *
 * GitHub's Actions job-logs REST endpoint — a perfectly
 * ordinary, already-allowlisted API call — answers with a 302 to a signed, short-lived Azure Blob
 * Storage URL (`*.blob.core.windows.net`); this is simply how that endpoint is documented to work,
 * requiring redirects. The blob host is not the credential's saved host, and a fresh
 * single-use signed URL is minted per call, so an operator cannot preconfigure that URL.
 * See `client.ts`'s `canFollowRedirect` contract for why redirects are safe without
 * widening the allowlist:
 *
 * 1. **GET only, enforced in `client.ts`, not by this policy.** `EgressPolicy` has no method axis —
 *    `sendWithPolicy` gates redirect-following to `request.method === "GET"` unconditionally, so
 *    raising `maxRedirects` here cannot let a POST/PUT/PATCH/DELETE `custom_credential_make_request`
 *    call auto-replay its body against a redirect target. A non-GET call that hits a 3xx gets the
 *    raw response back, exactly as it did before this policy existed.
 * 2. **Every hop is re-verified from scratch.** `sendWithPolicy` re-runs the FULL guard — scheme,
 *    DNS resolution, address classification, re-pinning — on the redirect target before connecting,
 *    the same property {@link MEDIA_IMPORT_EGRESS_POLICY}'s own doc explains: a redirect to
 *    `169.254.169.254` or a loopback address is rejected at the hop that introduces it, never
 *    merely at the URL this tool's caller typed.
 * 3. **`Authorization` is stripped on any cross-origin hop** (`client.ts`'s `SENSITIVE_HEADERS`,
 *    matched case-insensitively) — the credential's own injected header never reaches a host other
 *    than the one this process originally authenticated to.
 * 4. **The redirect target does NOT need to be on the credential's own saved-host allowlist, and
 *    that is intentional, not a gap.** `credentialed-request.ts`'s `resolveAllowedRequestUrl` checks
 *    only the ORIGINAL caller-supplied `url` against the credential's `baseUrl`/`additionalHosts`
 *    before any request is sent — it is never consulted again for a redirect hop, and this policy
 *    must not widen the GLOBAL scheme/address allowlist to `*.blob.core.windows.net` (that would
 *    grant read access to the whole of Azure Blob Storage, considered and rejected). The security
 *    argument for skipping BOTH allowlists on the redirect hop is (1) + (3) above together: the
 *    target carries no credential (auth was already stripped), and the URL itself was not
 *    attacker-supplied — it was minted by the API this credential was already trusted to call, in
 *    direct response to a request this tool already allowlist-checked. A host that never receives
 *    the secret and was never reachable except as this API's own answer needs no allowlist entry of
 *    its own.
 *
 * `maxResponseBytes`/`maxDecompressedBytes`/`connectTimeoutMs` are left at
 * {@link SINGLE_HOP_HTTPS_EGRESS_POLICY}'s own values on purpose: this tool's call shape (an API
 * response, not a file download) has not changed, only whether one extra, already-trusted hop may
 * be followed to reach it.
 */
export const CUSTOM_CREDENTIALS_EGRESS_POLICY: EgressPolicy = {
  ...SINGLE_HOP_HTTPS_EGRESS_POLICY,
  maxRedirects: 3,
};

/**
 * `site_backup_push`'s uploads to a git host: {@link CUSTOM_CREDENTIALS_EGRESS_POLICY} with a
 * 2-minute socket-idle ceiling instead of 10 s. That policy's 10 s caps EVERY request on its client,
 * whatever the caller asks for, and a live 212 MiB backup (2026-10-06) failed on its first blob: the
 * 42 MiB database went up, then GitHub stayed silent past 10 s while storing it, and the request
 * timed out with no response. The timer is idle time, not total time, so a body still uploading never
 * trips it. Same 1 MB response cap: the host's answers to blob and tree writes are small.
 */
export const SITE_BACKUP_EGRESS_POLICY: EgressPolicy = {
  ...CUSTOM_CREDENTIALS_EGRESS_POLICY,
  connectTimeoutMs: 120_000,
};

/** Anonymous Tovu-share download: buffered v1, public HTTPS only. The guard re-vets every hop,
 * pins DNS peers and bounds decoded bytes too; provider credentials never accompany this read.
 * Keep these byte limits equal to site-backup/share-policy's v1 caps (contract-tested).
 */
export const SITE_IMPORT_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 5,
  connectTimeoutMs: 30_000, maxResponseBytes: 300 * 1024 * 1024, maxDecompressedBytes: 300 * 1024 * 1024,
};

/**
 * The maximum publish-content bundle a peer may answer a PULL with. Deliberately far above
 * {@link SINGLE_HOP_HTTPS_EGRESS_POLICY}'s 1 MB: an export envelope is the workspace's whole
 * transportable corpus in one JSON body (54 live posts ≈ 115 KB of body text locally, per the
 * feature plan's own measurement), so a 1 MB cap would silently truncate a real site's export into
 * a body that no longer parses. 96 MiB is the same order as this install's own upload ceiling and
 * still bounded — a peer cannot stream an unbounded response into this process's memory.
 *
 * Also the cap this server (acting as the PULLING side) applies to a peer's `blob-get.ts` response
 * for one blob: that route sends the blob's raw bytes as base64 JSON, which inflates them ~1.33x, so
 * this must clear `TOVU_MAX_UPLOAD_BYTES`'s (`@jini-ai/cms/media`'s `MAX_DOCUMENT_BYTES`, 50 MiB as of
 * 2026-09-21) base64-inflated size (~66.7 MiB) with headroom — raised from 64 MiB alongside that
 * cap's own 2026-09-21 increase to 50 MiB, which the old 64 MiB value no longer cleared.
 */
export const PUBLISH_CONTENT_PEER_MAX_RESPONSE_BYTES = 96 * 1024 * 1024;

/**
 * `features/publish-content`'s own policy (2026-09-18, plan §1.6 / §4 task 10) for the outbound
 * push/pull leg — an authenticated call through a saved peer credential to another Tovu's
 * publish-content routes. A FOURTH literal rather than a widening of any policy above, following
 * this file's own rule that a consumer with genuinely different needs authors its own.
 *
 * What is unchanged and non-negotiable: `allowedSchemes: ["https"]`. The peer credential travels as
 * a bearer `Authorization` header on every request, so the scheme is a structural guarantee here,
 * not merely `peer-url.ts`'s validator opinion — the two agree deliberately, and this one is the
 * one that cannot be bypassed by a hand-edited database row.
 *
 * `maxRedirects: 0`, like {@link SINGLE_HOP_HTTPS_EGRESS_POLICY}: a peer is a Tovu at a URL the
 * operator typed, and its publish-content routes answer directly. Zero hops also makes
 * `peer-transport.ts`'s egress diagnosis exact — with no redirect target, the only refusal reachable
 * for an already-validated peer URL is the private-address one, which is what lets that diagnosis
 * name `devHostAllowlist` as the cause instead of guessing from the message text.
 *
 * ## `devHostAllowlist` and vendor neutrality (plan §0b)
 *
 * This is the ONE policy in this file whose allowlist is not a hardcoded `[]`. A legitimate peer may
 * sit on a private network — Railway and Render give services internal DNS names, AWS puts them in a
 * VPC, a bare VPS may run two Tovus behind one firewall, and a developer runs a second site on
 * loopback. The allowlist is an OPERATOR-set env var, `TOVU_PUBLISH_CONTENT_DEV_HOSTS`, read once at
 * composition time: a plain env var is the one configuration mechanism every one of those platforms
 * has, so nothing here assumes a platform-specific private-network shape. It stays a named
 * capability, never consumer code — no request, route, peer row or agent can add a host to it.
 */
export function createPublishContentPeerEgressPolicy(devHostAllowlist: readonly string[]): EgressPolicy {
  return {
    allowedSchemes: ["https"],
    denyPrivateAddresses: true,
    devHostAllowlist,
    maxRedirects: 0,
    connectTimeoutMs: 30_000,
    maxResponseBytes: PUBLISH_CONTENT_PEER_MAX_RESPONSE_BYTES,
    maxDecompressedBytes: PUBLISH_CONTENT_PEER_MAX_RESPONSE_BYTES,
  };
}

/**
 * Parses `TOVU_PUBLISH_CONTENT_DEV_HOSTS` into {@link createPublishContentPeerEgressPolicy}'s
 * allowlist. Comma-separated hostnames, whitespace-tolerant, empty entries dropped. IPv6 literals
 * are written WITHOUT brackets (`fd00::1`), matching what `client.ts` compares against after
 * stripping them — the same form a human would type.
 *
 * @returns An empty list when the variable is unset or blank, which is the safe default: every peer
 * must then resolve to a public address.
 * @complexity O(n) in the variable's length.
 */
export function parsePublishContentDevHosts({ raw }: { raw: string | undefined }, _optional = {}): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "");
}

/**
 * `features/web`'s `web_fetch_page`: an assistant-supplied PUBLIC page URL on any host. Its own literal
 * because it is the only policy here that allows plain `http` (plenty of small-business sites still
 * serve it, and the fetch is a credential-free read). Redirects are followed by the guard itself, which
 * re-runs scheme, credential, DNS and private-address checks on every hop, so a redirect to loopback,
 * RFC1918, link-local/metadata or IPv6 ULA/mapped addresses is refused at the hop that introduces it.
 * 5 MiB covers heavy marketing pages and large sitemaps; the transport stops reading at the cap.
 */
export const WEB_FETCH_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https", "http"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 5,
  connectTimeoutMs: 15_000, maxResponseBytes: 5 * 1024 * 1024, maxDecompressedBytes: 5 * 1024 * 1024,
};

/** Bind the web reader's loopback exception to this site's trusted configured origin.
 * @param required.origin Site configuration, never an assistant URL or request Host header.
 * @returns The public-only policy when no origin is configured; otherwise an exact-origin
 * loopback capability. Private, link-local and mixed DNS answers remain denied by Jini.
 * @throws TypeError for malformed site configuration.
 * @complexity O(n) time/space in the configured origin's length; no I/O.
 */
export function createSiteWebFetchEgressPolicy({ origin }: { origin?: string | undefined }, _options = {}): EgressPolicy {
  if (!origin) return WEB_FETCH_EGRESS_POLICY;
  return { ...WEB_FETCH_EGRESS_POLICY, loopbackOriginAllowlist: [new URL(origin).origin] };
}

/**
 * `features/web-screenshot`'s `web_screenshot_page`: every request the screenshot browser makes, for
 * any PUBLIC host, http allowed (small sites still serve it). Unlike {@link WEB_FETCH_EGRESS_POLICY},
 * `maxRedirects: 0`: the screenshot router follows each hop itself as a new guarded request, so
 * every hop of the page and of every subresource is re-checked (see
 * `@jini-ai/observability/web-evidence/playwright`'s request router header, used by the capture adapter in
 * `@jini-ai/observability/web-evidence/playwright-page-capture`). 15 MiB is the per-resource cap.
 */
export const WEB_SCREENSHOT_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https", "http"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
  connectTimeoutMs: 15_000, maxResponseBytes: 15 * 1024 * 1024, maxDecompressedBytes: 15 * 1024 * 1024,
};

/** Live-page reads reuse the media-import pinned-peer guard with manual feature-owned redirects. */
export const LIVE_PAGE_EGRESS_POLICY: EgressPolicy = {
  allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
  connectTimeoutMs: 15_000, maxResponseBytes: 1_000_000, maxDecompressedBytes: 1_000_000,
};
