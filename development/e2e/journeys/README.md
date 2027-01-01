# Browser journey migration notes

These are the original test assumptions for comparing older pins with the current flows. Selectors and routes describe the earlier UI. For post journeys use the shared draft helpers. Opening the editor and allocating a row are now separate actions. For provider journeys use the current accessible names and supply the key before expecting discovery.

## Desktop shell

A matching menu stays open: the next step picks the suggestion from it.

## Admin visual pins

Parse tab declarations without importing React or browser-only feature dependencies.
Fail closed on unsupported syntax so source changes cannot silently remove captures.

Screens that moved into @jini-ai/admin keep their tab ids in the package's built rules files.

2667cbdfd gates Observability's Queries tab as `...(visible ? [{ id: "queries", … }] : [])`.
The journey owner on the default TanStack adapter sees it, so capture the whenTrue literals.

ea4f8967a moved Recovery's tabs into an inline SettingsDialogShell `tabs` array.

## Agent page pins

The DOM attribute changed immediately —

— but the decisive check is whether REACT's own state changed, not just the DOM. Give React a
frame to re-render (mirrors the driver's own `settle()`, two animation frames), then check a
state-DERIVED side effect: `publishCredentialRowReadyToSave` gates Save on a non-blank token,
which is real React state (`row.token`), not the raw input's own value. If the prototype-setter
write only touched the DOM and React never saw it, `row.token` stays "" and Save stays
disabled regardless of what `.value` shows.

And the value must still be what was written — not reverted by a stale-render fight, and not
silently cleared.

## Byok pins

@file BYOK Azure "incompletely supported" path (2026-08-04 dispatch, item #9).

The dispatch brief frames Azure as a provider option whose configuration path is
"understood to be incompletely supported" and asks whether selecting it and filling a
`baseUrl` is a dead end with no feedback, a misleading error, or a silent no-op.

**Live-reproduced verdict: it is none of the three.** Model discovery for `protocol:
'azure'` short-circuits server-side (`model-catalog.ts#listProviderModels`) with an
explicit, correctly-worded message — `"Azure OpenAI deployment discovery is not supported
from the inference endpoint."` — rendered by the SAME `.jini-field-hint.is-error` element
every other discovery failure uses. It is honest, not silent, and not confusing.

**What IS real, and worth tracking, is a genuine asymmetry the brief didn't anticipate:**
model discovery and Test Connection do NOT treat Azure the same way. Discovery refuses
unconditionally — even a syntactically-garbage `baseUrl` gets the clean "not supported"
message, because the azure branch in `listProviderModels` returns before the base-URL is
ever parsed. Test Connection, by contrast, is NOT short-circuited for Azure at all
(`connection-test.ts`'s `azure` case in `buildProviderCall` builds a real Azure OpenAI
chat-completions URL and `testProviderConnection` actually fetches it) — so the exact same
garbage `baseUrl` that discovery waves through with a clean message instead surfaces
`"Invalid baseUrl"` from Test Connection, and a real unreachable endpoint surfaces the raw,
untranslated `"fetch failed"` (a bare Node/undici `TypeError#message`, with the actual DNS/
connection-refused reason left in `.cause` and never surfaced). `describe` block 1 below
pins the good (discovery) behavior; block 2 pins the asymmetry and the opaque failure text,
flagged explicitly as a gap worth knowing about, NOT fixed here.

**A separate, generic bug this file's Azure scenario happens to make maximally visible**:
`ExecutionTab`'s model-discovery `useEffect` re-fires on every `config.byok.baseUrl`
change with no debounce (`ExecutionTab.tsx`'s dep array includes `config.byok.baseUrl`
directly). Every OTHER preset ships a pre-filled default `baseUrl`, so an operator rarely
types one from scratch; Azure's preset baseUrl is `''` (`DEFAULT_PROVIDER_PRESETS`'s
`azure-openai` entry), which FORCES the operator to type the whole endpoint by hand,
firing one `/assistant/execution/models` POST per keystroke — measured live at 30+ requests
typing a 38-character URL. Harmless for Azure specifically (the request never leaves this
server — see above), but the same effect fires for every other protocol too, where a typed
`baseUrl` edit with an already-saved API key present WOULD spam the real provider on every
keystroke. That's a real, separately-reportable finding beyond this file's Azure scope;
`describe` block 4 asserts settled discovery once per edit as an expected failure until fixed.

Runs against this file's own hermetic two-server harness (`../playwright.admin.config.ts`),
never a shared dev server. One login per `test()` for the `request`-fixture blocks
(matching `byok-ssrf-guard.spec.ts`/`byok-empty-key-guard.spec.ts`'s convention — see
either file's header for why: the real `LOGIN_STRICT` rate limiter, untouched, is tripped
by this suite's OWN login volume, not by anything under test), one login per `test()` for
the page-driven blocks (the UI has no other way to authenticate).

Targeted by the inputs' own distinguishing attributes, NOT by `label:has-text(...)`. The label
form looks cleaner but is not unique here: `has-text` matches a substring anywhere in the
label's subtree, and the API-key label contains the word "Model" in its own help text, so
`label:has-text("API key") input` resolved to BOTH the key field and the model combobox and
failed Playwright's strict-mode check.

`.jini-byok-card .jini-field-input-row input`, not `input[type="password"]`: the API key
field's `type` toggles to `text` whenever the form's "Show"/"Hide" reveal button is clicked
(`ByokProviderForm.tsx`'s `revealKey` state) — a real attribute, but not a stable identity.
`.jini-field-input-row` is the structural wrapper only the API key field's row uses (Base URL
and Model are plain `.jini-field` labels with no such wrapper), so it stays unique across the
whole suite regardless of reveal state. Standardized across every `byok-*.spec.ts` file
2026-08-05.
The two LEDGER-owned fields first, and let their autosave fully settle before the key is typed.
The ordering is load-bearing — see the note below.

First prove discovery reached the finished URL. A blocked probe or broken harness must fail
normally; only the known over-eager request count is an expected failure.

Immediate, because `config.byok.protocol` changing re-fires the discovery effect right
away with whatever baseUrl the azure preset seeds — which is `''`. This is accurate
(there genuinely is no baseUrl yet), not misleading, even though it appears before the
operator has done anything.

A single `.fill()` (not per-keystroke — that behavior is this file's own dedicated
block below) settles the discovery effect on the real, azure-specific message.

## Forms

Forms journeys (SCOPE.md W6, second half): build a form in the admin, embed it on a published
page, submit it as an anonymous visitor, and read the submission back in the admin.

Public, no-login submission is INTENDED (owner, 2026-10-04): a form on a public page must accept
strangers. So the stress cases here are the abuse ones: honeypot spam, the per-(IP, form) rate
limit (5 / 60 s, burst 0, `@jini-ai/cms/forms/site/rate-limit-profile`), a spoofed X-Forwarded-For not
resetting it, double submit, oversized and unknown fields, markup in answers, and an anonymous
caller never reading submissions back.

Every test uses its OWN form, because the rate limiter keys on (source IP, form id) and every
request in this suite comes from the same loopback IP.

Public markup comes from `apps/website/src/features/forms/html-render.ts`; the submit route is
`server/inbound/public-http/routes/site/forms-submit.ts` (JSON for fetch callers, a 303 PRG for a
real `Accept: text/html` form post).

## Media pins

Opens a brand-new post and waits for its editor route — same shape
 `post-editor-image-sizing.spec.ts` already uses in this directory (duplicated, not imported,
 per that file's own precedent for small per-suite scenario setup).

`domcontentloaded`, not the default `load` — same trap `access-tokens.spec.ts`'s own header
documents for `networkidle` turned out to also bite plain `load` here (measured live: a bare
`page.goto("/admin/posts")` timed out at 30s against this admin's open SSE settings feed).

## Posts

The id is the row's UUID from the create response, not the URL segment: since `0e8ca8ac7` the slug
 follows the title until first publish, so the first save moves the editor to a new slug URL.

## Posts pins

Wait for the real live-site navigation, not the iframe's initial about:blank document.

Copied (not imported) from `post-editor-preview-branches.spec.ts` — see that file's own header
 for why this directory duplicates small scenario setup instead of sharing it.

Clicks "New Post", waits for the editor route, and returns the new post's id and slug. Copied
 (not imported) from `post-editor-toolbar.spec.ts` — small enough that duplicating it keeps this
 file readable on its own, matching this directory's own DAMP-over-shared-helper convention for
 scenario-adjacent setup (`test-design` skill: "avoid shared setup for the scenario logic itself").

Clicks "New Post", waits for the editor route, and returns the new post's id (from the URL) and
 its auto-assigned slug (read off the slug field once the post has loaded).

## Widgets menus

fb8962f41 moved the editor's save error into the top `.notice.error` alert banner.
