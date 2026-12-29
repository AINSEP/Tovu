# Source review follow-up

Reviewed current source at `ffd9a13abf` against the omitted areas in the September reviews. The September 4–5 review's original cutoff and Pacific time window reproduce its 521-commit inventory. A content-based Git filter identified 22 changes to agent handles or agent attributes under application and content directories in that window. The earlier estimate covered a broader set of tagging work. These counts identify review candidates. The checks below follow selected changes to their current callers.

| Surface | Evidence and disposition |
| --- | --- |
| Agent handles | The admin's screen registry derives page ids and entity templates from panel declarations. The shared driver resolves those templates through the app's authenticated lookup. The four handle suites exercise stable item ids, omitted optional handles, and nested dialog handles. Registry tests exercise entity lookup and routing. Coverage is strongest for widgets, form controls, media pickers and the shared screen map. A full control-by-control inventory remains open. |
| Settlement and refactors | The post save checks request ownership before applying success, failure and cleanup. Theme activation also serializes writes. Roles and taxonomy now bind shared controllers. The taxonomy switch tests exercise stale failure settlement, and admin tests cover post, theme and collection changes. Page conversion state belongs to an editor keyed by route slug, which remounts when the selected page changes. |
| Admin screens | Sites, SEO and collections tests exercise route state, request bindings and editor controls. The collection editor tests assert accessible names and required fields. The phone-width screenshot suite discovers 69 cases. The test matrix still needs a rendered keyboard and focus pass. |
| Desktop shell | The boot tests verify startup ordering, that termination handling is armed before site startup, and that errors stop subsequent steps. Cache maintenance selects evidence by exact platform and Electron version. The evidence table is empty, so it records unknown verdicts. A packaged probe remains necessary before enabling maintenance. |
| Desktop speech | The packaged helper location is injected into the shared speech host. The admin voice port reads the preload bridge and reports unavailability in a regular browser. The rebuilt preload and desktop tests exercise bridge forwarding and input validation. A packaged macOS run is needed to verify recognition permissions, native startup and termination. |
| Content, design and theme CSS | The seed drift check matches generated content to its source. Both installed static themes passed the containment guard. A Chromium palette check sampled 32 text and background pairs across both themes and both modes. All reached 4.5:1, with a minimum of 4.78:1. The sample covers palette tokens and leaves keyboard order, focus visibility on actual pages, overlays and the document corpus for further review. |
| Outbound request defenses | Existing unit tests exercised destination validation and redirect handling against injected transports for the HTTP client and screenshot resource adapter. The review covered defensive behavior of those bindings. |
| Source control and deployment | The credential setup tests check the response projection and current-run binding. The static publishing adapter tests assert that returned provider errors redact the resolved credential fields. Live publishing and provider calls were outside this validation. |
| Developer tooling | Dead-path tests cover relative imports, repository-relative references and stale exceptions. Coverage tests distinguish failing execution from usable evidence and preserve zero-hit included files. The path scanner explicitly excludes regex-literal parsing. |
| Evals | Search fixture tests check when changes in ordering should pass or fail, and site guide tests exercise deterministic planning. Search quality on real databases and assistant behavior against live models remain separate runs. |

## Finding corrected

The static theme containment check counted a bare tag rule under a feature condition, container query or scoped group as evidence that every instance of the element was bounded. The scanner now excludes those limited groups while accepting an unconditional cascade layer. Added a regression for both cases and ran the check against both installed static themes.

## Verification

- 607 admin tests across 29 files.
- 115 desktop boot, preview, cache, preload and speech tests after rebuilding the preload.
- 115 HTTP, tooling and deterministic eval tests.
- 40 publishing, identity and theme tests, followed by 10 theme guard tests after the fix.
- 51 earlier dead-path and coverage-integrity tests.
- Seed content drift and static theme guard checks.

The commit inventory is a sampling frame. A complete review of the skipped historical commits, including prose, content and design changes, remains open.

## Error handling and dependency audit

Reviewed the integrated revision `96192ad268`.

| Finding | Current evidence |
| --- | --- |
| Run-store failure reported as invalid JSON | The tool-execution integration test forces a store failure and verifies HTTP 500 for execution and catalog reads. It passed. |
| Provider proxy streams upstream error text | The installed shared route reports the provider error to the host and sends a fixed message with a request ID. |
| Memory dependency failures reported as bad requests | The installed memory routes report store failures through the host with a fixed message and request ID. Input validation retains its own response. |
| Four failing integration cases | The original case names were unavailable. The cases still need to be identified before their status can be verified. |
| Effective-settings request returns HTTP 400 | The route requires a namespace and the client rejects a blank namespace before sending the request. The admin integration checks passed. |
| Type-only circular dependencies | The dependency report still shows loops through type-only imports, including federation and newsletter examples. A tracker issue records the follow-up. |
| Missing boot failure cause | The desktop boot reporter records the original error and returns an incident reference. The boot failure tests passed. |
| Legacy site-share error module | The module and its references are gone. |

## Consent and hosted form verification

- Existing full-document theme pages receive a consent loader when consent is enabled. The HTTP checks passed for a page without a loader, a page with an older loader tag, and consent turned off.
- The shared settings catalog reports secret definitions as unwritable. The write handler also rejects secret settings and directs callers to their credential-entry flow.
- The hosted form adapter passed three local checks for consent-gated markup, direct embedding with consent disabled, and static export. The Cloud network denied access to the provider, so an external form was not exercised.

## Desktop shell end-to-end run

At revision `96192ad268`, the desktop shell Playwright suite ran on Linux with Electron 45.7.0 and a virtual X display. The result was **4 passed, 6 failed, 2 macOS-only cases skipped**. Both boot-token cases lost their page context during admin navigation. Other failures covered the initial window URL and two site-card interactions. Several workers also reported permission errors while removing disposable fixtures. The tracker records the failed run.

The admin and desktop production builds and the end-to-end TypeScript check passed.
