# Scoped end-to-end run

Use a disposable copy of the designated test site. Record the revision, fixture revision,
browser and OS before the run. Confirm that the target URL belongs to the fixture
before signing in or making changes.

Obtain owner approval for the estimate and hard caps before starting any cloud run.
Include the maximum wall time, worker count, retries, live requests and spend in
the approval. Estimate browser compute and live provider usage separately. Set the
job deadline and provider limits before launch. End the run when a cap is reached
and record the cases that remain pending.

| Pass | Coverage | Evidence |
| --- | --- | --- |
| Browser, fixture services | Sign-in, page and post editing, settings, plugin management, and visitor navigation | Per-case outcomes and a trace for each failure |
| Assistant, fixture services | Composer, tool results, cancellation, and visible approval before deletion | Trace showing the pending approval and the result of the owner's choice |
| Assistant, live services | A small separately approved set of real assistant journeys | Sanitized run identifiers, per-case outcomes, elapsed time and actual spend |

Use the existing browser journey runner. Run with one worker and zero retries for
the initial estimate. List cases first and record the exact selection in the approval
request. Reuse the capability prompt matrix for live assertions and confirm the
result in the UI. Preserve failure evidence before tearing down the fixture, and
record skips and setup failures separately from passes.

Optional media for owner review: landing-page animation and screenshots, one short
tutorial per agent plugin, and a vertical 9:16 cutdown of each tutorial. Scope and
estimate these separately before recording.

## Fixture-only first pass

The first pass covers sign-in and session persistence, the public home page,
page and post publication to the test site, settings locale persistence, a
local plugin interaction, and the assistant's stubbed approval card. The
browser journey runner creates its own disposable seeded site for this pass.
Record that fixture separately if the designated site's snapshot is unavailable.

After approval of a 20-minute cap with one worker, zero retries, and zero live
provider requests, use the following selection. It omits cases that require
host-specific visual baselines or live credentials. Reserve one minute of the
approved time for cleanup and evidence collection.

```sh
selection='login, reload keeps the session|public home at phone width|create an HTML page|create, publish, see it public|the language picked in Settings persists|enable, Analyze now on an unsaved draft|typing while a CONFIRM card is pending|confirm sends exactly one decision'

TOVU_E2E_REAL_SERVICES=0 TOVU_E2E_ASSISTANT_AGENT= \
  timeout --kill-after=10s 19m npm run e2e:journeys -- \
    --project=chromium --workers=1 --retries=0 --global-timeout=1080000 \
    --grep "$selection" \
    smoke.journey.ts pages.journey.ts posts.journey.ts settings-locale.journey.ts \
    plugins.journey.ts assistant.journey.ts
```

Use Playwright's list mode to confirm the selection before an approved run.
Keep the runner's failure traces and record actual elapsed time and run status.
A setup failure or time limit leaves cases pending unless their assertions ran.

## Desktop release hand checks

Run against the packaged macOS candidate with a disposable site. Record the
candidate revision, OS, and pass or fail evidence for each row before signing off.

| Check | Expected result |
| --- | --- |
| Toolbar layout | Back and Forward sit next to the URL. Verify that the controls and URL stay readable at the minimum window width. |
| History across surfaces | Navigate from a public page into admin. Back returns to the public page and Forward returns to the same admin page. |
| Reload | With both a Back and a Forward entry available, reload the current page. Both entries still lead to the same destinations. |
| Keyboard history | With the page focused, Cmd+[ goes back and Cmd+] goes forward. Confirm the URL and displayed page after each shortcut. |
| Native menus | History is present and its navigation actions follow the toolbar state. Help has no custom entries. |
| Restart click-through | Restart the site from its card, then open the public page and admin again. Both load from the restarted server and the card preview refreshes. |

Record a screenshot or short recording for layout and menu checks. For navigation
and restart, record the steps taken and the resulting page or error. Keep rows
pending when a packaged candidate or the required display is unavailable.

## Card preview timing

Use the release candidate on a real desktop with a disposable public site. Test
cold and warm loads, a page with slow fonts and images, rapid same-site
navigation, and switching away before a capture finishes. Include the slowest
supported desktop available for the check.

The desktop lifecycle journey attaches JSON with load-to-cache and load-to-card
timings before and after restart. These are upper-bound observations because
they include test polling and, for the card, the switch back to the sites list.

Record monotonic timestamps for the last eligible guest navigation event,
the first visually complete frame, capture start and finish, and card update.
Use a fixture with a visible marker that changes when its images and fonts are
ready. Record a screen capture to check that the preview actually contains
the marker. Count missing, early and superseded captures separately.

Compare the median and 95th percentile of event-to-complete-frame and
event-to-card-update durations. Report the sample count for each scenario.
The current debounce is 1.5 seconds after an eligible event. The capture path
reads the live guest and has no separate paint-settle timer. Keep the debounce
until the measurements show what can change without storing an incomplete or
superseded frame.
