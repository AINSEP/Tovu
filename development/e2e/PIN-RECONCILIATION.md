# Consolidated bug-pin reconciliation

T34 round 3 source review, 2026-11-30. No tests or application journeys were executed.
This document records one completed reconciliation; it is not acceptance evidence for all 73 pins.

## Pages preview scroll

`pages-editor-scroll-flush.spec.ts` was migrated into `journeys/pages.pins.journey.ts`.
Its historical `restores the same-origin preview window after its document loads again` body
was permanently skipped after `f65fb186a` deliberately removed `allow-same-origin`. The original
why-comments identify preview scroll memory as an accepted loss of the opaque sandbox. Current
Tovu PageEditor binds the published Jini `PAGE_PREVIEW_IFRAME_SANDBOX`; its admin tests already
require the sandbox and preview remount behavior. No Jini or product-policy change is needed.

The replacement, `an opaque preview remount reloads saved HTML at the top without admin access`,
saves long HTML, renders it, scrolls to 480, unmounts the iframe by switching tabs, and requires
the remounted document to show the saved heading at scroll zero. It checks the exact sandbox
flags before and after remount, the opaque `null` origin, and refusal to read the parent admin
document. The original textarea-scroll and active-Interactive-save tests remain. The intent
fixture retains all three historical titles under `reconciled.originalTitles`, alongside the
exact three current titles. All existing historical comment hashes remain required.

The former test had no executable assertion against the current contract. This replacement
deliberately changes the retired same-origin expectation; it does not claim scroll restoration
has returned. The existing exact `[unrun-edit]` registry stage and certificate scope are unchanged.

## Declaration ownership after helper extraction

The old consolidation guard searched only top-level wrapper statements and their inline tests.
Pins now use block-scoped wrappers, registration helpers and factories returning registration
functions. The guard follows these local bindings in declaration order using a TypeScript AST
and a source-only symbol table. It preserves duplicate calls, exact title text, original counts
(282 historical / 285 reviewed declarations) and every historical comment hash. It refuses
recursive helpers and ambiguous callable factory returns. It does not execute source or resolve
imports. Uncalled functions and test/hook runtime callbacks cannot count as registered pins.

This is a static declaration guard. It does not expand loop-generated test counts, interpret
arbitrary JavaScript, follow imported registration helpers or replace Playwright collection.
Keep runtime certification in the existing registry reporter.

## Cloud commands

On a prepared cloud checkout, run the focused analyzer tests and then the exact migration guard:

```sh
node --import tsx --test development/e2e/__tests__/bug-pin-declarations.unit.test.ts
node --import tsx --test development/e2e/__tests__/journey-consolidation.unit.test.ts
npm run e2e:journeys -- pages.pins.journey.ts --project=chromium --grep 'Bug pin: pages-editor-scroll-flush'
```

Run the normal cloud TypeScript checks for the affected development helpers too. These commands
were not run locally. The full migration guard may still fail on the drift below; preserve those
failures and reconcile against product code rather than regenerating the manifest from source.
The focused browser command is diagnostic acceptance for this pin, not a registry certificate.
Run the existing source and packaged commands in `REGISTRY-GATES.md` separately.

## Remaining source drift and missing evidence

Static literal inspection identified these entries for the next reconciliation slice. This list
is not a complete AST/Playwright inventory and does not establish which historical behavior is owed.

- `pages-editor.spec.ts`: the draft-preview title still mentions a notice that source explicitly
  records as removed by owner commit `58a7c284e`.
- `post-editor-open-redirect-link.spec.ts`: source now pins protocol-relative URL refusal in the
  Link dialog; the fixture still describes neutralizing it on the published page.
- `site-assistant-highlight.spec.ts`, `site-assistant-navigation.spec.ts` and
  `site-assistant-persistence.spec.ts`: several historical highlight/navigation/action-queue titles
  no longer appear literally in their destinations. Check current published Jini contracts before
  deciding whether the missing declarations were retired or need restoration.
- `static-site-tab.spec.ts`: the current declaration starts with Cloudflare Pages as the default;
  the fixture still says GitHub Pages is the default.
- `theme-explore-narrow-sidebar.spec.ts`: inspect the current parameterized narrow-sidebar title
  against the stored template, retaining all viewport assertions.

The referenced `ADS-memory/.local-artifacts/web-journeys-0112/` artifact is absent from this
checkout. A coordinator with those original artifacts must reconcile real findings, platform
snapshots and environment failures; no runtime finding can be closed from this source review.
The full guard's existing paid-tag checks and historical comment hashes also need cloud triage.

Live-service acceptance, Windows executable/bundle identity, and automated scheduling/upload
remain separate slices. Live-account and scheduling policy are still owner decisions.
