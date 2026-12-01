# Tovu Cloud check · backlogtovu

Base revision `434ef23b8b28c745734d834d5bf8a4e1cf1e0457`. Ran on Node 24.22.1 after sourcing `/workspace/.tovu-build/env.sh`.

Ran with the preinstalled Jini checkout linked at `5ba32bed7`. The logged-out session integration file completed on both SQLite and PGlite. All targeted files passed on the base revision.

## Brief results

| Listed test or file | Test file | Result |
| --- | --- | --- |
| aligns jini-roles-list-table cells and phone action slots to the reading direction | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| aligns list-table cells and phone action slots to the reading direction | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| cookie consent page (integrations/jini-admin/consent-screen.css) | `apps/admin/src/integrations/jini-admin/__tests__/jini-class-host-css.unit.test.ts` | PASS now |
| keeps the sidebar divider, heading and status badges on their flow edges | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| src/integrations/jini-admin/__tests__/jini-class-host-css.unit.test.ts > host CSS for the Jini screens keeps the generic look > cookie consent page (integrations/jini-admin/consent-screen.css) | `apps/admin/src/integrations/jini-admin/__tests__/jini-class-host-css.unit.test.ts` | PASS now |
| src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > list-table cards keep their label gutter in RTL > aligns jini-roles-list-table cells and phone action slots to the reading direction | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > list-table cards keep their label gutter in RTL > aligns list-table cells and phone action slots to the reading direction | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| src/styles/__tests__/admin-flow-rtl-css.unit.test.ts > navigation follows the control's inherited direction > keeps the sidebar divider, heading and status badges on their flow edges | `apps/admin/src/styles/__tests__/admin-flow-rtl-css.unit.test.ts` | PASS now |
| missing or stale Tovu notices refuse packaging without printing success | `apps/desktop/src/verify-package-cli.test.ts` | PASS now |
| package and every release staging path check shell and payload inputs before packaging | `apps/desktop/src/packaging-selection.test.ts` | PASS now |
| the desktop journey harness loads through Playwright on the supported Node runtime | `apps/desktop/src/e2e-harness-import.test.ts` | PASS now |
| apps/website/src/server/__tests__/integration/admin-logout-session.unrun.integration.test.ts | `apps/website/src/server/__tests__/integration/admin-logout-session.unrun.integration.test.ts` | PASS now |
| negotiated AG-UI with ids uses the real segment writer and ends the identified turn once | `apps/website/src/server/runtime/composition/modules/__tests__/site-assistant-turn.stream.unit.test.ts` | PASS now |
| the release evidence template records every target and owner check for the exact candidate | `development/scripts/__tests__/desktop-assistant-release-gate.unit.test.ts` | PASS now |
| the release guide publishes a non-Latest prerelease before smoke evidence and owner promotion | `development/scripts/__tests__/desktop-assistant-release-gate.unit.test.ts` | PASS now |

## Test commands and final counts

Run from the Tovu root after sourcing `/workspace/.tovu-build/env.sh`. Parenthesized commands enter `apps/admin`.

| Command | Passed | Failed | Skipped | Cancelled | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| `(cd apps/admin && npx vitest run src/integrations/jini-admin/__tests__/jini-class-host-css.unit.test.ts)` | 3 | 0 | 0 | 0 | 0 |
| `(cd apps/admin && npx vitest run src/styles/__tests__/admin-flow-rtl-css.unit.test.ts)` | 19 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/desktop/src/e2e-harness-import.test.ts` | 1 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/desktop/src/packaging-selection.test.ts` | 12 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/desktop/src/verify-package-cli.test.ts` | 40 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/__tests__/integration/admin-logout-session.unrun.integration.test.ts` | 8 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/modules/__tests__/site-assistant-turn.stream.unit.test.ts` | 8 | 0 | 0 | 0 | 0 |
| `node --import tsx --test development/scripts/__tests__/desktop-assistant-release-gate.unit.test.ts` | 9 | 0 | 0 | 0 | 0 |
| **Total** | 100 | 0 | 0 | 0 | |
