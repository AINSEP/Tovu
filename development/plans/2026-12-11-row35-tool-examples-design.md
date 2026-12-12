# Owner-orders row 35 revised design

## Gemini points

| Point | Decision | Why |
|---|---|---|
| Check who owns `web_fetch_page` and remove the override now if Jini ships it | Accepted | Installed `@jini-ai/platform@0.7.12` and Jini source both return the exact example Tovu overrides. [Installed factory](/Users/la/Programming/Tovu/node_modules/@jini-ai/platform/dist/web/agent-tools.js:47) · [Jini source](/Users/la/Programming/Jini/packages/platform/src/web/agent-tools.ts:64) |
| Verify callers and re-exports of `withHostInputExample` | Accepted | The two production calls are in base assembly and late admin registration. The host-example test is the only other importer. The assistant barrel exports two types from the module, and the daemon entrypoint has no reference to the helper. [Base call](/Users/la/Programming/Tovu/apps/website/src/assistant/tool-registrations.ts:590) · [Late call](/Users/la/Programming/Tovu/apps/website/src/assistant/admin-command-surface.ts:248) · [Barrel](/Users/la/Programming/Tovu/apps/website/src/assistant/index.ts:117) |
| Distinguish authored examples from generated fallbacks | Accepted | The six shared tools marked “Generated” have no authored example in either copy of their owning package. The installed Core validator generates those discovery fallbacks. [Core validator](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/tool-command-validation.js:178) |
| Confirm the 21-entry count, 13 removals, and mixed installed versions | Accepted | The checked-out branch and its local origin ref both contain 21 entries. The lockfile and installed package metadata agree on the versions below. [Map](/Users/la/Programming/Tovu/apps/website/src/assistant/tool-registrations.ts:480) · [Removed IDs](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts:17) · [Lockfile](/Users/la/Programming/Tovu/package-lock.json) |
| Confirm Tovu owns the admin `site_guide` registration | Accepted | Tovu supplies the catalog, schema, and parser. Jini Agentic supplies the underlying overview and explain service. [Tovu catalog](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/site-guide-tools.ts:36) · [Jini service](/Users/la/Programming/Jini/packages/agentic/src/core/site-guide/site-guide.ts:50) |
| Correct imprecise source references | Accepted | The call sites are lines 590 and 248. The recovery and identity catalogs put the relevant definitions in separate entries, linked under **For jini-5e**. |
| Use the existing catalog and descriptor fields | Accepted | `buildDomainRegistrations` forwards `AgentToolDefinition.inputExample`, and CMS builds the promotion descriptor directly. [Registration kit](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/registration-kit.js:486) · [Promotion descriptor](/Users/la/Programming/Jini/packages/cms/src/media/site/promote-chat-attachment.ts:186) |
| Check the injected CMS asset schemas | Accepted | Tovu and both existing CMS test fixtures admit `site`, `media`, and `path`. A caller with a narrower schema can have the example dropped by Core’s existing validation. [Tovu schema](/Users/la/Programming/Tovu/apps/website/src/features/asset-transfer/asset-sources.ts:42) · [Copy fixture](/Users/la/Programming/Jini/packages/cms/src/asset-transfer/__tests__/copy-tool.test.ts:7) · [Transform fixture](/Users/la/Programming/Jini/packages/cms/src/media/site-transform/__tests__/tool.test.ts:45) |
| Drop custom redaction for static test failures | Accepted | The assertions consume checked-in sample metadata. Ordinary assertion output with the tool ID suffices. |
| Test both halves of the `site_guide` move | Accepted | The direct builder test would pass with the old map entry still present. Calling the helper with `bare("site_guide")` detects that duplicate. [Existing fixture](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts:11) |
| Observe the attachment test fail before dependency adoption | Accepted | `buildDaemonAttachmentTools` returns the CMS registration before the admin surface applies the fallback, so the presence assertion fails on installed CMS 0.7.12. [Attachment builder](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/assistant-tool-exec.ts:318) |
| Pass `ALL_CHAT_DELETE_TOOLS` to the deferred catalog test | Accepted | The fixture already accepts that option, and production uses it to assemble the admin registry. [Fixture](/Users/la/Programming/Tovu/apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts:20) · [Production assembly](/Users/la/Programming/Tovu/apps/website/src/assistant/admin-command-surface.ts:245) |
| `plugin_source_delete` needs that opt-in to appear | Rejected | The plugin source handler owns its confirmation, and its ID is absent from Tovu’s chat-delete allowlist. The test should still require the ID explicitly. [Plugin binding](/Users/la/Programming/Tovu/apps/website/src/features/plugin-runtime/host-tool-binding.ts:66) · [Allowlist](/Users/la/Programming/Tovu/apps/website/src/contracts/headless/assistant-permanent-deletes-policy.ts:13) |
| Assert that command preparation keeps the authored example | Accepted | Core can return a valid command while dropping an example and setting `exampleDiagnostic`. Checking validation alone misses that discovery behavior. [Core inspection](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/tool-command-validation.js:152) |
| Account for pre-collapse `content_read` list members | Accepted | The assembled registry exposes the derived cards, which prefer get examples over list examples. Every row-35 ID survives the collapse in its own right. [Card example selection](/Users/la/Programming/Tovu/apps/website/src/assistant/content-read-tool.ts:317) |
| Replace broad substring checks with targeted removal assertions | Accepted | A declaration check for the map and a module export check for the helper cover the intended removal. A source reference search verifies the callers at handoff. |

## 1. Already done

The host map has **21 entries** at `329497b55f1daba8b8497d15ed9571ebb6ecbfaa`, which is both the checked-out commit and the local `origin/fix/jini-0715-wiring` ref. Commit `ff0d4ea525` removed 13 entries. The row-28 follow-up also covered `web_fetch_page`, whose duplicate lives inline in the Tovu web catalog. That brings the migration inventory to **22 tools**. One example moves within Tovu, one duplicate can be deleted now, and 20 examples need Jini changes. [Host map](/Users/la/Programming/Tovu/apps/website/src/assistant/tool-registrations.ts:480) · [Web override](/Users/la/Programming/Tovu/apps/website/src/features/web/agent-tools.ts:18)

Installed Core, Daemon, and Agentic are **0.7.16**. Platform and the five packages that still need examples are **0.7.12**. The last two columns count only examples authored by the owning package. Installed Core can generate fallbacks for `custom_credential_set_username`, `custom_credential_verify`, `files_copy`, `identity_policy_create`, `identity_role_create`, `image_transform`, and `site_guide`. [Lockfile](/Users/la/Programming/Tovu/package-lock.json) · [Core example generation](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/tool-command-validation.js:98)

| Tool ID | Owner | Current Tovu example | Installed Jini authored | Jini source authored |
|---|---|---|---|---|
| `backup_execute_restore` | `@jini-ai/db` | `{"restorePointId":"pre-launch-backup"}` | None | None |
| `backup_plan_restore` | `@jini-ai/db` | `{"restorePointId":"pre-launch-backup"}` | None | None |
| `custom_credential_make_request` | `@jini-ai/integrations` | `{"label":"Studio API","method":"GET","url":"https://api.example.com/v1/status"}` | None | None |
| `custom_credential_set_username` | `@jini-ai/integrations` | `{"label":"Studio archive","username":"studio-operator"}` | None | None |
| `custom_credential_verify` | `@jini-ai/integrations` | `{"label":"Studio API"}` | None | None |
| `files_copy` | `@jini-ai/cms` | `{"sources":[{"root":"site","path":"drafts/brand.md"}],"destination":{"kind":"library"}}` | None | None |
| `identity_policy_create` | `@jini-ai/user-management` | `{"name":"Editorial review","description":"Review and prepare draft posts"}` | None | None |
| `identity_role_create` | `@jini-ai/user-management` | `{"name":"Editorial reviewer"}` | None | None |
| `image_transform` | `@jini-ai/cms` | `{"source":{"root":"media","path":"studio-hero"},"outputs":[{"path":"studio-hero-small.webp","format":"webp","resize":{"width":600}}],"destination":{"kind":"media"}}` | None | None |
| `media_promote_chat_attachment` | `@jini-ai/cms` | `{"attachmentRef":"attachment:8e3515e8-591d-4dfa-8afd-77dfa5aca451","alt":"The studio at sunrise"}` | None | None |
| `plugin_source_create` | `@jini-ai/plugins` | `{"id":"editorial-checklist","name":"Editorial checklist","description":"Guidance for reviewing drafts"}` | None | None |
| `plugin_source_open` | `@jini-ai/plugins` | `{"id":"editorial-checklist"}` | None | None |
| `plugin_source_list` | `@jini-ai/plugins` | `{"id":"editorial-checklist"}` | None | None |
| `plugin_source_read` | `@jini-ai/plugins` | `{"id":"editorial-checklist","path":"README.md"}` | None | None |
| `plugin_source_write` | `@jini-ai/plugins` | `{"id":"editorial-checklist","path":"README.md","content":"# Editorial checklist\nReview headings before publishing."}` | None | None |
| `plugin_source_edit` | `@jini-ai/plugins` | `{"id":"editorial-checklist","path":"README.md","oldString":"Review headings","newString":"Review links and headings"}` | None | None |
| `plugin_source_seal` | `@jini-ai/plugins` | `{"id":"editorial-checklist"}` | None | None |
| `plugin_source_rollback` | `@jini-ai/plugins` | `{"id":"editorial-checklist"}` | None | None |
| `plugin_source_delete` | `@jini-ai/plugins` | `{"id":"editorial-checklist","path":"old-notes.md"}` | None | None |
| `recovery_resolve_deep_link` | `@jini-ai/db` | `{"envelope":{"v":1,"correlationId":"incident-42","siteId":"studio-site","ledgerEventId":null,"restorePointId":"pre-launch-backup","drift":"none","intent":"view","issuedAt":"2026-12-09T12:00:00Z"}}` | None | None |
| `site_guide` | Tovu | `{"operation":"overview"}` | N/A | N/A |
| `web_fetch_page` | `@jini-ai/platform` | `{"url":"https://example.com/about"}` (inline) | Same example | Same example |

## 2. Gap list

| Gap | User outcome | Side | Files to touch |
|---|---|---|---|
| A. Move the guide example | The admin guide publishes an overview call from its own registration. | Tovu, now | `server/runtime/composition/site-guide-tools.ts`, its existing test, `assistant/tool-registrations.ts`, and `assistant/__tests__/host-input-examples.unit.test.ts` under `apps/website/src/`. |
| B. Remove the web override | The admin web tool uses the example shipped by Platform and picks up future edits from its owner. | Tovu, now | `features/web/agent-tools.ts` and `features/web/__tests__/agent-tools.unit.test.ts` under `apps/website/src/`. |
| C. Publish the 20 shared examples | Discovery shows concrete inputs authored by the teams that own the schemas. | Jini | The seven owning files and their existing tests under **For jini-5e**. |
| D. Retire the host fallback | Base and late admin registrations publish the examples shipped by their owners. | Tovu, after Jini release and separate dependency adoption | `assistant/tool-registrations.ts`, `assistant/admin-command-surface.ts`, the catalog test and fixture, and the existing attachment binding test under `apps/website/src/`. |

## 3. Design per gap

**A. Move `site_guide` onto its admin catalog entry.** Add `inputExample: { operation: "overview" }` beside `inputSchema: SITE_GUIDE_SCHEMA`. Remove the `site_guide` map entry in the same commit. `buildSiteGuideRegistrations({ deps }, options?)` already carries the example onto the descriptor through `buildDomainRegistrations`. `readSiteGuideInput({ input })` accepts this call without a topic. The visitor guide has its own registration path. [Admin registration](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/site-guide-tools.ts:105) · [Input parser](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/site-guide-tools.ts:44) · [Visitor binding](/Users/la/Programming/Tovu/apps/website/src/assistant/site/capability-registry.ts:151)

**B. Use Platform’s web definition directly.** In `webAgentToolCatalog`, replace the object spread and local `inputExample` with the direct result of `webFetchPageToolDefinition({ permission, urlDescription, destinationNote })`. Keep the existing argument values and delete the stale release comment. The shipped definition already has the same example, so this change is a deletion of duplicate metadata. [Tovu binding](/Users/la/Programming/Tovu/apps/website/src/features/web/agent-tools.ts:18) · [Platform definition](/Users/la/Programming/Tovu/node_modules/@jini-ai/platform/dist/web/agent-tools.js:32)

**C. Author the shared examples at their owners.** Use `AgentToolDefinition.inputExample` for the catalog entries and `descriptor.inputExample` for attachment promotion. Tovu continues to supply the existing host copy, asset schema, and dependency ports. The examples are static documentation values. The work requires metadata fields and tests, with the app wiring the packages through its existing composition. [Credential binding](/Users/la/Programming/Tovu/apps/website/src/features/custom-credentials/agent-tools.ts:24) · [Asset bindings](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/tool-catalog-manifest.ts:627) · [Promotion descriptor](/Users/la/Programming/Jini/packages/cms/src/media/site/promote-chat-attachment.ts:186)

**D. Delete both fallback calls together.** Once Tovu’s locked dependencies ship all 20 examples, delete `hostInputExamples` and `withHostInputExample`. In `buildAssistantToolRegistrations`, pass `approvedRegistrations` directly to `prepareReadRegistrations`, before scoping and batching. In `registerSurfaceTools`, register each existing `hostRegistrations` result directly and drop the helper import. Attachment promotion enters through that late path when `media_upload_asset` is present. [Base call](/Users/la/Programming/Tovu/apps/website/src/assistant/tool-registrations.ts:590) · [Late call](/Users/la/Programming/Tovu/apps/website/src/assistant/admin-command-surface.ts:248) · [Attachment builder](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/assistant-tool-exec.ts:318)

## 4. Failing-first tests

| Gap | Classification | Test and assertion |
|---|---|---|
| A | **failing-first** | In `apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts`, use the existing `deps()` fixture with `buildSiteGuideRegistrations({ deps: deps() })`. Assert that the returned `site_guide` descriptor has exactly `{ operation: "overview" }`, run the schema checks below, and assert that `readSiteGuideInput({ input: descriptor.inputExample })` returns the same value. The raw descriptor assertion fails before the catalog edit. |
| A | **failing-first** | In `apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts`, assert `withHostInputExample({ registration: bare("site_guide") }).descriptor.inputExample === undefined`. The old map entry makes it fail. |
| A | **regression guard** | Keep the existing checks for the 13 removed IDs and the `backup_plan_restore` fallback and authored precedence. |
| B | **failing-first** | In `apps/website/src/features/web/__tests__/agent-tools.unit.test.ts`, use `node:test`’s existing module mock support to give the Platform factory a different valid example. Dynamically import the Tovu catalog after installing the mock and assert that it exposes the supplied example. The inline override masks it on the original code. |
| B | **regression guard** | Rerun `apps/website/src/features/web/__tests__/tool-registrations.unit.test.ts` against the real installed package. Its existing tests cover the catalog-to-registration binding and web behavior. |
| C | **failing-first** | In the owning Jini tests listed below, require an authored example for every one of the 20 IDs before validating it. Run against the current owner implementations first. CMS attachment promotion is checked on the returned `ToolRegistration.descriptor`. |
| D | **failing-first** | In the future `apps/website/src/assistant/__tests__/tool-input-examples.test.ts`, assert that `tool-registrations.ts` has no top-level `hostInputExamples` declaration and that the module has no `withHostInputExample` export. Both assertions fail with the fallback in place. |
| D | **failing-first** | In `apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec.unit.test.ts`, use `buildDaemonAttachmentTools({ deps, registrations: [upload] }, { getLookup })` with the existing fixtures and stub upload descriptor `id: "media_upload_asset"`. Require `media_promote_chat_attachment.descriptor.inputExample` before admin assembly. Observe this fail on locked CMS 0.7.12 before dependency adoption. |
| D | **regression guard** | Return `registrations` from `realToolCatalog()` before registry preparation. Call `realToolCatalog({}, { permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS })`. Require each of the 19 migrated shared base IDs and `site_guide` to be present with an example. Apply the schema checks to every example on the returned registrations and, in the attachment test, every example returned by `buildDaemonAttachmentTools`. Rerun the existing admin surface tests. |

For the removal test, match the declaration beginning with `const hostInputExamples` at the start of a source line and check `Object.hasOwn(toolRegistrationsModule, "withHostInputExample") === false`. Check both production call sites with `rg` at handoff. The catalog validation covers the descriptors registered after `content_read` collapse, including the assembled cards. The cards’ private get/list members are exercised through their own suites.

Use `createCommandValidation` from `@jini-ai/core/tool-command-validation` with `new Validator(schema as Schema, "2020-12", false)` from `@cfworker/json-schema`. Read the raw `descriptor.inputExample` first. For each present example, JSON round-trip it and assert equality with the original. Call `inspectCommand(descriptor, { generateExample: false })`, fail if the result has `reason`, then assert that `exampleDiagnostic` is `undefined`, the prepared descriptor’s example equals the round-tripped value, and `checked.command.validate(roundTripped)` returns `[]`. Use the tool ID in assertion messages. Examples remain optional outside the required IDs. [Installed API](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/tool-command-validation.d.ts:29) · [Jini test pattern](/Users/la/Programming/Jini/scripts/testing/authored-examples.mjs:8)

## 5. Codex Cloud build brief

### Land now

Use Node 24 and a fresh `codex/35-build` branch from `origin/fix/jini-0715-wiring`. The branch’s lockfiles supply all APIs required for this work. Scope is the two Tovu metadata changes and their tests.

From the repository root, set up and record the unmodified baseline. The website-only install and SDK build follow CI. [CI setup](/Users/la/Programming/Tovu/.github/workflows/ci.yml:57)

```sh
git switch -c codex/35-build origin/fix/jini-0715-wiring
node development/scripts/install-without-desktop.mjs ci
npm ci --prefix apps/admin
npm ci --prefix apps/site-chat
npm run build --workspace=packages/sdk

run_row35_tests() {
  TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json node --import tsx \
    --import ./development/test-support/composed-bundle-env.ts \
    --test --experimental-test-module-mocks "$@"
}

run_row35_tests \
  apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts \
  apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts \
  apps/website/src/features/web/__tests__/tool-registrations.unit.test.ts

npm run typecheck
npm run typecheck:tests
npm run typecheck:admin
```

1. **Guide.** Add the two Gap A assertions to `site-guide-tools.test.ts` and `host-input-examples.unit.test.ts` at the paths above. Run those files and observe the two failures. Add `inputExample: { operation: "overview" }` to the existing `site_guide` catalog entry in `apps/website/src/server/runtime/composition/site-guide-tools.ts`. Delete the `site_guide` key in `apps/website/src/assistant/tool-registrations.ts`.
2. **Web.** Add `apps/website/src/features/web/__tests__/agent-tools.unit.test.ts` with one isolated `node:test` case. Import the real `@jini-ai/platform/web` inside the case, then use `t.mock.module("@jini-ai/platform/web", { namedExports: { … } })` to substitute a `webFetchPageToolDefinition` that calls the real factory with the same arguments and returns its definition with `inputExample: { url: "https://example.com/help" }`. Dynamically import `../agent-tools.js` and assert that the `web_fetch_page` entry in `webAgentToolCatalog` exposes that example. Run the file and observe it fail. In `apps/website/src/features/web/agent-tools.ts`, delete the stale comment, object spread, and local example so the catalog contains the factory result directly.
3. Commit by logical unit under the repo’s unattended rules. Run the verification below after the edits. Pull with rebase before each push, verify the push, and report the branch, pushed SHAs, baseline results, observed failures, and final check results.

```sh
run_row35_tests \
  apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts \
  apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts \
  apps/website/src/features/web/__tests__/agent-tools.unit.test.ts \
  apps/website/src/features/web/__tests__/tool-registrations.unit.test.ts

npm run lint -- \
  apps/website/src/server/runtime/composition/site-guide-tools.ts \
  apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts \
  apps/website/src/assistant/tool-registrations.ts \
  apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts \
  apps/website/src/features/web/agent-tools.ts \
  apps/website/src/features/web/__tests__/agent-tools.unit.test.ts

npm run typecheck
npm run typecheck:tests
npm run typecheck:admin
```

### After Jini release

1. Prepare the deferred tests against the current lockfile first. Rename `apps/website/src/assistant/__tests__/host-input-examples.unit.test.ts` to `tool-input-examples.test.ts` and replace the helper tests with the removal and discovery assertions in §4. In `apps/website/src/assistant/__tests__/real-tool-catalog.fixture.ts`, store the result of `buildAssistantToolRegistrations` in `registrations`, register it as today, and return `{ registry, catalog, registrations }`. Add the attachment assertion to `apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec.unit.test.ts`. Run the removal and attachment tests with the old packages to record the expected failures.
2. Land the cleanup on a base whose committed lockfile has already adopted all five example-bearing packages through the separate dependency update. Verify the examples in the installed packages. Delete the fallback and both calls as described in §3. Confirm there are no other production references with `rg -n 'withHostInputExample|hostInputExamples' apps/website/src --glob '!**/__tests__/**'`.
3. Run the deferred suite below with the same runner, lint the changed files, and run the three typechecks from the current brief. This cleanup changes source and tests only.

```sh
run_row35_tests \
  apps/website/src/assistant/__tests__/tool-input-examples.test.ts \
  apps/website/src/assistant/__tests__/admin-command-surface.test.ts \
  apps/website/src/server/runtime/composition/__tests__/site-guide-tools.test.ts \
  apps/website/src/server/runtime/composition/modules/__tests__/assistant-tool-exec.unit.test.ts \
  apps/website/src/features/web/__tests__/agent-tools.unit.test.ts
```

### For jini-5e

Add the 20 examples to the existing definitions. Use the schema fixtures in the owning package tests. Run the presence assertions before adding the examples, then verify command preparation retains them. The two CMS asset catalogs accept `sourceSchema` from the host. Their current fixtures and Tovu all admit these examples. Test against those existing fixtures. A narrower caller schema can cause Core to omit the example through its existing diagnostic path. [Authored-example helper](/Users/la/Programming/Jini/scripts/testing/authored-examples.mjs:8) · [Copy fixture](/Users/la/Programming/Jini/packages/cms/src/asset-transfer/__tests__/copy-tool.test.ts:7) · [Transform fixture](/Users/la/Programming/Jini/packages/cms/src/media/site-transform/__tests__/tool.test.ts:45)

| Package | Owning definitions | Existing tests to extend |
|---|---|---|
| `@jini-ai/db` | [Restore plan and execute](/Users/la/Programming/Jini/packages/db/src/recovery/agent-tools.ts:123) · [Deep link](/Users/la/Programming/Jini/packages/db/src/recovery/agent-tools.ts:169) · [Installed catalog](/Users/la/Programming/Tovu/node_modules/@jini-ai/db/dist/recovery/agent-tools.js:97) | `packages/db/src/__tests__/recovery/agent-tools.test.ts` |
| `@jini-ai/integrations` | [Credential catalog](/Users/la/Programming/Jini/packages/integrations/src/custom-credentials/agent-tools.ts:147) · [Installed catalog](/Users/la/Programming/Tovu/node_modules/@jini-ai/integrations/dist/custom-credentials/agent-tools.js:89) | `packages/integrations/src/custom-credentials/__tests__/agent-tools.unit.test.ts` |
| `@jini-ai/cms` | [Copy](/Users/la/Programming/Jini/packages/cms/src/asset-transfer/copy-tool.ts:51) · [Transform](/Users/la/Programming/Jini/packages/cms/src/media/site-transform/tool.ts:34) · [Attachment promotion](/Users/la/Programming/Jini/packages/cms/src/media/site/promote-chat-attachment.ts:186) · [Installed copy](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/asset-transfer/copy-tool.js:9) · [Installed transform](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/media/site-transform/tool.js:17) · [Installed promotion](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/media/site/promote-chat-attachment.js:169) | `packages/cms/src/asset-transfer/__tests__/copy-tool.test.ts`, `packages/cms/src/media/site-transform/__tests__/tool.test.ts`, `packages/cms/src/media/site/__tests__/attachment-tools.test.ts` |
| `@jini-ai/user-management` | [Role creation](/Users/la/Programming/Jini/packages/user-management/src/server/agent-tools.ts:254) · [Policy creation](/Users/la/Programming/Jini/packages/user-management/src/server/agent-tools.ts:305) · [Installed role](/Users/la/Programming/Tovu/node_modules/@jini-ai/user-management/dist/server/agent-tools.js:160) · [Installed policy](/Users/la/Programming/Tovu/node_modules/@jini-ai/user-management/dist/server/agent-tools.js:207) | `packages/user-management/src/server/__tests__/agent-tools.schema-agreement.test.ts` |
| `@jini-ai/plugins` | [Plugin-source catalog](/Users/la/Programming/Jini/packages/plugins/src/runtime/source-tool-catalog.ts:23) · [Installed catalog](/Users/la/Programming/Tovu/node_modules/@jini-ai/plugins/dist/runtime/source-tool-catalog.js:12) | `packages/plugins/src/runtime/__tests__/plugin-host-copy.test.ts` |

| Tool ID | Proposed `inputExample` |
|---|---|
| `backup_execute_restore` | `{"restorePointId":"pre-launch-backup"}` |
| `backup_plan_restore` | `{"restorePointId":"pre-launch-backup"}` |
| `custom_credential_make_request` | `{"label":"Studio API","method":"GET","url":"https://api.example.test/v1/status"}` |
| `custom_credential_set_username` | `{"label":"Studio archive","username":"studio-operator"}` |
| `custom_credential_verify` | `{"label":"Studio API"}` |
| `files_copy` | `{"sources":[{"root":"site","path":"drafts/brand.md"}],"destination":{"kind":"library"}}` |
| `identity_policy_create` | `{"name":"Editorial review","description":"Review and prepare draft posts"}` |
| `identity_role_create` | `{"name":"Editorial reviewer"}` |
| `image_transform` | `{"source":{"root":"media","path":"studio-hero"},"outputs":[{"path":"studio-hero-small.webp","format":"webp","resize":{"width":600}}],"destination":{"kind":"media"}}` |
| `media_promote_chat_attachment` | `{"attachmentRef":"attachment:8e3515e8-591d-4dfa-8afd-77dfa5aca451","alt":"The studio at sunrise"}` |
| `plugin_source_create` | `{"id":"editorial-checklist","name":"Editorial checklist","description":"Guidance for reviewing drafts"}` |
| `plugin_source_open` | `{"id":"editorial-checklist"}` |
| `plugin_source_list` | `{"id":"editorial-checklist"}` |
| `plugin_source_read` | `{"id":"editorial-checklist","path":"README.md"}` |
| `plugin_source_write` | `{"id":"editorial-checklist","path":"README.md","content":"# Editorial checklist\nReview headings before publishing."}` |
| `plugin_source_edit` | `{"id":"editorial-checklist","path":"README.md","oldString":"Review headings","newString":"Review links and headings"}` |
| `plugin_source_seal` | `{"id":"editorial-checklist"}` |
| `plugin_source_rollback` | `{"id":"editorial-checklist"}` |
| `plugin_source_delete` | `{"id":"editorial-checklist","path":"old-notes.md"}` |
| `recovery_resolve_deep_link` | `{"envelope":{"v":1,"correlationId":"incident-42","siteId":"studio-site","ledgerEventId":null,"restorePointId":"pre-launch-backup","drift":"none","intent":"view","issuedAt":"2026-12-09T12:00:00Z"}}` |

Return the published version and example coverage of each of the five packages for the separate Tovu dependency-adoption task.

## 6. Open questions and risks

- **Release versions.** The inspected source and installed packages still lack the same 20 examples. The exact published versions are open. Cleanup depends on the contents of the adopted packages, so this design does not assign a release number.
- **Count.** The owner-orders row says 22 tools were in the host map. The verified count is 21 map entries plus the separate inline web duplicate. [Owner orders](/Users/la/Programming/Tovu/development/owner-orders.md:54)
- **Verification.** I checked the original 21 map values, the web example, and the proposed credential URL in memory against the installed command schemas, using Tovu’s actual asset schema. I also confirmed that the current web binding masks a changed Platform example. The full Tovu runner stopped before assertions because its composed-bundle fixture could not create a cache directory in the read-only workspace. The Cloud brief owns the baseline, failing-first runs, and final verification.

Second opinion: Gemini 4 Neon agreed with the metadata migration and approved it with changes because the shipped web example allows immediate deletion, while the deferred tests need to prove fallback removal and verify that authored examples survive discovery preparation.