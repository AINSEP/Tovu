# Tovu Cloud check · covtovu

Base revision `3e81e585836db5a3b4e64ea240b4d3248f717658`. Ran on Node 24.22.1 after sourcing `/workspace/.tovu-build/env.sh`.

Ran with the preinstalled Jini checkout at `5ba32bed7`. For the admin entry rerun, I compiled the checkout’s integrations React sources into a scratch copy. The installed artifact lacked the declared `@jini-ai/integrations/react/admin-credentials/byok-footer-status` export target. I temporarily pointed the admin dependency link at that scratch copy for the test and restored it afterward.

FIXED the companion case ‘preflight refusal logs neither server secrets nor candidate text’ in `apps/website/src/server/runtime/composition/modules/__tests__/assistant-agent-plugin-preflight.integration.test.ts`. A diagnostic run identified the third captured warning as the bundled `charts-recharts` initializer. The fixture now awaits plugin startup before spying on preflight warnings. It still checks the exact warning count, retained diagnostics, and redaction of both canaries.

## Brief results

| Listed test or file | Test file | Result |
| --- | --- | --- |
| src/__tests__/unit/main-entry-render-error.unit.test.tsx [ src/__tests__/unit/main-entry-render-error.unit.test.tsx ] | `apps/admin/src/__tests__/unit/main-entry-render-error.unit.test.tsx` | PASS now |
| BYOK composition rechecks durable plugin-run liveness when an attempt observer fails | `apps/website/src/server/runtime/composition/modules/__tests__/assistant-agent-plugin-preflight.integration.test.ts` | PASS now |
| a form provider whose metadata starts throwing keeps its last readable label and working plan | `apps/website/src/server/runtime/composition/__tests__/provider-plugins.unit.test.ts` | PASS now |
| a lowered turn whose tracing port rejects ends with Stop and releases its run and close listener | `apps/website/src/server/runtime/composition/modules/__tests__/assistant-byok-turn.cleanup.unit.test.ts` | PASS now |
| a successful import forwards the caller's exact abort signal to the guarded GET | `apps/website/src/features/media-import/__tests__/fetch-image.test.ts` | PASS now |
| access confirmation renders fixed grants and includes all rows by default | `apps/website/src/contracts/core/__tests__/human-confirm.lifecycle.test.ts` | PASS now |
| access confirmation renders fixed grants and omits selected rows | `apps/website/src/contracts/core/__tests__/human-confirm.lifecycle.test.ts` | PASS now |
| an enabled public assistant with no saved credential does not emit a broken widget | `apps/website/src/server/inbound/public-http/routes/site/__tests__/site-chat-selection.test.ts` | PASS now |
| isHeld refuses an absent record and checks ownership again after recovery | `apps/website/src/platform/site-dir/__tests__/unit/site-running.unit.test.ts` | PASS now |
| isHeld refuses an unreadable record and checks ownership again after recovery | `apps/website/src/platform/site-dir/__tests__/unit/site-running.unit.test.ts` | PASS now |
| measurement sums every ops folder and cleanup shares one removal limit across them | `apps/website/src/server/runtime/composition/retention-policies/database-copies.test.ts` | PASS now |
| the Handlebars worker removes both real template require hooks while preserving the JSON loader | `apps/website/src/server/inbound/public-http/http/site/__tests__/worker-entry-thread.unit.test.ts` | PASS now |

## Test commands and final counts

Run from the Tovu root after sourcing `/workspace/.tovu-build/env.sh`. Parenthesized commands enter `apps/admin`.

| Command | Passed | Failed | Skipped | Cancelled | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| `(cd apps/admin && npx vitest run src/__tests__/unit/main-entry-render-error.unit.test.tsx)` | 1 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/contracts/core/__tests__/human-confirm.lifecycle.test.ts` | 28 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/features/media-import/__tests__/fetch-image.test.ts` | 67 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/platform/site-dir/__tests__/unit/site-running.unit.test.ts` | 11 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/public-http/http/site/__tests__/worker-entry-thread.unit.test.ts` | 3 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/inbound/public-http/routes/site/__tests__/site-chat-selection.test.ts` | 3 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/__tests__/provider-plugins.unit.test.ts` | 55 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/modules/__tests__/assistant-agent-plugin-preflight.integration.test.ts` | 11 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/modules/__tests__/assistant-byok-turn.cleanup.unit.test.ts` | 1 | 0 | 0 | 0 | 0 |
| `node --import tsx --test apps/website/src/server/runtime/composition/retention-policies/database-copies.test.ts` | 9 | 0 | 0 | 0 | 0 |
| **Total** | 189 | 0 | 0 | 0 | |

Earlier attempts used the commands in the table above. Subsequent rows replace earlier runs of the same file in the totals.

| Attempt | Files run | Commands with nonzero exit |
| --- | ---: | ---: |
| initial | 10 | 2 |
| diagnostic | 1 | 1 |
| refreshed-admin-dependency | 1 | 0 |
| preflight-fix | 1 | 0 |
