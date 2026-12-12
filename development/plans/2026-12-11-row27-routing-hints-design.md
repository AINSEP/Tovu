**Row 27 — tool-routing hints and `alwaysLoaded`**

## Gemini points

| Point | Decision | Why |
|---|---|---|
| 1. Unconditional `omitPlaybook` drops fallback pins and matches | Accepted | Tovu filters the playbook from ranking and both pin renderers before either path knows whether the body was delivered. |
| 2. A preserved `0.2.0` revision silently becomes a pointer | Accepted | Successful seeding selects the new digest and retains the old bytes, but a failed seed can leave the old digest effective. Preserve delivery for a trusted, enabled `0.2.0` with an absent flag. |
| 3. Keep `playbook.ts` a leaf and avoid a second manifest read | Accepted | It already takes a resolver. The resolver can expose metadata from the package it selected, and explicit `false` can return the pointer without a fallback warning. |
| 4. Verify both daemon preflight modes | Accepted | Legacy preparation and offer mode both use `sitePluginContext`. Both run before the daemon reads the playbook for its launch overlay. |
| 5. Accept `tool_id` in `describe_tool` | Accepted | Installed MCP accepts `id`, `toolId`, and `name`. Jini source already uses argument normalization for these aliases and for `search_tools.max_results`. |
| 6. Put navigation intent in the first sentence | Accepted | Tovu indexes the first paragraph, and Jini can reduce the published preview to the first sentence within 300 characters. |
| 7. Check the other Trash previews before attributing the call count | Accepted | `trash_item`, `trash_purge_item`, and `content_post_delete` distinguish reversible removal from purge in their opening sentences. The evidence establishes specific detours, with no attribution for the full 21–29 calls. |
| Verify installed versions and publish status | Accepted | The lockfile and installed manifests agree on mixed versions. `publish_content_status` has its own readiness description later in the CMS catalog. |
| Remove the publish card promise as stale | Rejected | The CMS handler runs its peer protocol autonomously, but Tovu’s outer approval wrapper applies the installed `publish/policy` classification and can open a human card. |
| Verify relay instructions on the client-facing surface | Accepted | The nonce, polling cadence, message ordering, deduplication, and cancellation rule are in the direct `check_messages` description published by `tools/list`. This covers clients that ignore initialization instructions. |
| Verify description truncation and the Trash override | Accepted | The installed preview uses a 300-character limit and treats a period followed by whitespace as a sentence boundary. The current Trash override matches a sentence in the installed CMS description exactly. |
| Verify BYOK paging and waiting | Accepted | `wait_for` and `read_tool_result` are MCP-local. The MCP spill pointer names `read_tool_result`. BYOK uses its own command surface and relies on the individual job’s status contract. |
| Cover capability-triggered guidance | Accepted | Jini’s capability path bypasses relevance ranking, so a rank-only omission cannot represent delivered guidance. No current Tovu tool declares a `site-guide` guidance trigger. |
| Include the core contract and avoid temporary host plumbing | Accepted | `InstalledAgentPlugin` comes from the core lifecycle contract, and installed scoped `start` and `offer` carry only `pinned`. A manifest reread would leave delivery accounting unresolved. |
| Distinguish failing-first tests from regression guards | Accepted | The published tool contracts, normal playbook delivery, existing size checks, and ordinary-pin behavior are already present. The fallback and playbook-only-pin cases need separate tests for the runtime switch. |

## 1. Already done

- **The playbook ships on both paths.** Tovu seeds `how-tovu-works` `0.2.0` enabled by default. The site resolves the default skill through the existing activation, selection, and trust checks. The daemon adds it to the system overlay, and BYOK puts it after the system preamble. The reader caps the rendered body, including owner notes, at 8,192 UTF-8 bytes and falls back to a load pointer with a redacted warning. The separate `build-agent-plugin` skill is available on demand. [Bundle](/Users/la/Programming/Tovu/content/agent-plugins/how-tovu-works/plugin.json:3) · [Reader](/Users/la/Programming/Tovu/apps/website/src/assistant/playbook.ts:27) · [Daemon RPC](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/agent-daemon-core-rpc.ts:163) · [BYOK system prompt](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/assistant-byok-preflight.ts:96)
- **Installed Jini exposes the flag to the parser.** `@jini-ai/agent-plugins/manifest` returns `true` and `false` and warns when it ignores a malformed value. The installed index drops the flag. Low-level `prepare` can distinguish `alwaysLoaded` from other `loaded` IDs, but scoped `start` passes only pins, and scoped `offer` has no `alwaysLoaded` input. Both the installed files and Jini source show those limits. The lockfile resolves `agent-plugins`, `agentic`, `core`, and `daemon` at `0.7.16`, and `mcp`, `cms`, and `diagnostics` at `0.7.12`. [Installed index](/Users/la/Programming/Tovu/node_modules/@jini-ai/agent-plugins/dist/lifecycle/installed-package-index.js:6) · [Scoped preflight](/Users/la/Programming/Jini/packages/agent-plugins/src/site/automatic-agent-plugins.ts:68) · [Offer input](/Users/la/Programming/Jini/packages/agent-plugins/src/lifecycle/automatic-use.ts:371)
- **The installed MCP host already owns relay, paging, and waits.** Its relay-enabled tool list publishes `check_messages` with the exact nonce and message-handling rules. `read_tool_result` advertises `nextOffset`, the spill notice names the tool, and `wait_for` explains `poll_after_seconds`. Supported batch tools advertise a generated `items` field and one-call guidance. [Run tool host](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/run-tool-host.js:37) · [Relay](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/message-relay.js:58) · [Result paging](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/tool-result-pages.js:85) · [Batch projection](/Users/la/Programming/Tovu/node_modules/@jini-ai/core/dist/batch-tool-inputs.js:123)
- **The Trash display fix shipped in `7e8ec00819`.** A deleted page displays as `page` and retains stored `entityType: "post"`. The run record shows the empty `page` filter and `CONTENT_POST_NOT_FOUND` detour. The row 27 brief supplies the 21–29 call count and the `tool_id` rejection. [Run record](/Users/la/Programming/Tovu/development/open-bugs.md:17) · [Page Trash regression](/Users/la/Programming/Tovu/apps/website/src/server/inbound/admin-http/routes/trash/__tests__/page-display-kind.integration.test.ts:109) · [Installed describe schema](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/tools/tool-catalog-tools.js:231)

## 2. Gap list

| Gap | User outcome | Production files |
|---|---|---|
| **A. First-choice tool hints** | The first Trash lookup can find a deleted page. Draw, chart, and credential requests surface the appropriate tool and action. | `features/trash/tool-registrations.ts`, `assistant/render-ui-tool.ts`, `features/custom-credentials/credential-save-tool.ts` |
| **B. Duplicate prompt guidance** | The assistant keeps the directions it needs on the surface where it acts, with fewer system-prompt and playbook tokens. | `content/agent-plugins/how-tovu-works/skills/how-tovu-works/SKILL.md`, `server/inbound/assistant/{assistant-system-overlay,agent-daemon-scope-runtime}.ts` |
| **C. Flagged bundle and accurate playbook delivery** | The updated bundle carries `alwaysLoaded`. Once Jini carries actual delivery through preflight, the body appears once, a pointer leaves the playbook eligible, and a playbook-only pin leaves other relevant guidance eligible. | Bundle manifest now. Existing lifecycle, system-prompt, and preflight paths after Jini release. |

TypeScript paths in the design are relative to `apps/website/src` unless shown in full.

## 3. Design per gap

**A. Put the action in the first sentence.** In `trashListDescription`, prepend a short sentence such as `List items already in Trash, using entityTypes: ["post"] or omitting entityTypes to find deleted pages.` Append the existing display-kind clarification to the shared description and delete the exact-string replacement. Use the returned title and `displayKind` to identify the row, follow `nextCursor` as needed, and pass `trashItemId` to the existing confirmed purge tool. Restore still takes the stored `entityType` and `entityId`. `trash_item` remains the route for reversible removal. Use the existing choice flow if several rows match and the intended target is unclear. [Tovu Trash descriptor](/Users/la/Programming/Tovu/apps/website/src/features/trash/tool-registrations.ts:46) · [Preview projection](/Users/la/Programming/Tovu/node_modules/@jini-ai/mcp/dist/server/tools/tool-catalog-tools.js:298)

Lead `assistant_render_ui` with `Draw, show, or chart in the admin using an interactive surface.` Keep component discovery and the chat-versus-canvas behavior in the rest of the description. Move the playbook’s default choice of interactive rendering over static HTML or a separate dataviz skill into that description. Lead `credential_save` with `Open a secure card to save a missing credential or rotate a named credential on request.` Keep its kind, target, reuse, and pending-card instructions. [Render tool](/Users/la/Programming/Tovu/apps/website/src/assistant/render-ui-tool.ts:26) · [Credential card tool](/Users/la/Programming/Tovu/apps/website/src/features/custom-credentials/credential-save-tool.ts:5)

**B. Delete rules with a verified destination.** Remove the D1 relay sentence from `overlayBrowsingAndScope`, the `messageRelayEnabled` option from `buildBaseSystemOverlay`, and the mirrored runtime predicate. The existing Jini host still decides whether to publish `check_messages`. Remove the shared playbook’s MCP paging and waiting clauses and its generic batch pitfall. Keep attachment routing and the shell restrictions. BYOK follows the status guidance returned by the job or documented on its tool. Shorten the rendering and credential rows while retaining the cross-tool routes for plugin sign-in, app secrets, and MCP configuration. Keep the original bug rationale in the rule-mapping test when removing a bug-driven prompt line. [Overlay](/Users/la/Programming/Tovu/apps/website/src/server/inbound/assistant/assistant-system-overlay.ts:148) · [Runtime overlay wiring](/Users/la/Programming/Tovu/apps/website/src/server/inbound/assistant/agent-daemon-scope-runtime.ts:81) · [Playbook](/Users/la/Programming/Tovu/content/agent-plugins/how-tovu-works/skills/how-tovu-works/SKILL.md:25)

Keep navigation, screenshot scope and width reporting, and the publish routing and safeguards in the playbook or overlay for this build. The installed navigation preview loses the open/bring-up wording, the screenshot contract returns dimensions without the reporting instruction, and the publish preview can lose exact scope and overwrite guidance. The publish status tool owns readiness and destination questions. [Navigation indexing](/Users/la/Programming/Tovu/apps/website/src/assistant/tool-catalog-query.ts:45) · [Screenshot descriptor](/Users/la/Programming/Tovu/node_modules/@jini-ai/diagnostics/dist/web-evidence/web-screenshot/agent-tools.js:17) · [Publish catalog](/Users/la/Programming/Tovu/node_modules/@jini-ai/cms/dist/publish/content/agent-tools.js:8)

**C. Ship the bundle now and switch the reader with the preflight contract.** Bump the bundled playbook to `0.2.1` and set `extensions.jini.alwaysLoaded: true`. Use the existing seeder and verify that the selected installed manifest carries the flag. A successful seed records the new digest and retains the previous revision. An explicit workspace-disable remains effective. The existing host reader continues to supply the system body in this build. Activating the flag and changing pin or ranking behavior are one follow-up. [Seeder](/Users/la/Programming/Jini/packages/agent-plugins/src/lifecycle/seed-bundled.ts) · [Digest selection](/Users/la/Programming/Tovu/node_modules/@jini-ai/agent-plugins/dist/lifecycle/resolve-agent-plugin-refs.js:220)

After Jini release, widen the result accepted by the **existing** `readPlaybook({ workspaceLayout, resolve }, options)` seam. A successful resolver result supplies `promptPrefix` and selected-package metadata containing `pluginId`, `version`, and parsed `alwaysLoaded`. Jini projects that metadata from the same package that supplied the skill. Tovu keeps `TOVU_AGENT_PLUGIN_IDENTITY_READ`, single-match resolution, bundled-digest preference, and the existing host overlays. The leaf still receives values through its resolver. Its result becomes `{ kind: "body", text: string } | { kind: "pointer", text: string }`.

For `how-tovu-works`, inline the default skill on `true`, with compatibility for a trusted, enabled `0.2.0` whose parsed flag is absent. An explicit `false` takes the quiet pointer path. On newer revisions, missing or malformed metadata also takes the pointer path, with the existing metadata diagnostic for malformed values. Disabled, missing, unreadable, untrusted, or oversized bodies use the existing fallback and redacted diagnostics. Measure the final rendered text after owner notes. Preserve system delivery independently of chat plugin mode and exclusions.

Use the same result for system placement and preflight on each attempt. BYOK already resolves the system prompt before `preparePluginGuidance`. On the daemon, the site preflight must resolve the playbook before both legacy and offer preparation and return its text in the existing response once Jini can carry it. The launcher consumes that text in the current overlay slot and the separate late playbook read can be deleted. On `body`, strip the playbook from explicit pins and pass its ID separately as system-delivered guidance. On `pointer`, use the ordinary pin, ranking, and explicit-load paths, subject to their existing admission rules. This replaces the unconditional `omitPlaybook` calls. [Daemon preflight ordering](/Users/la/Programming/Tovu/apps/website/src/server/inbound/assistant/agent-daemon-run-start.ts:369) · [Shared daemon context](/Users/la/Programming/Tovu/apps/website/src/server/runtime/composition/modules/assistant-tool-exec.ts:126) · [Installed preflight response projection](/Users/la/Programming/Tovu/node_modules/@jini-ai/daemon/dist/http/agent-plugin-preflight.js:59)

## 4. Tests

| Gap | Classification | Test and expected result |
|---|---|---|
| A | **failing-first** | `assistant/__tests__/admin-command-surface.test.ts` calls real `search_tools` with deleted-page, draw/chart, and save/rotate queries. Assert the respective returned descriptions contain the exact `post` filter, interactive admin-render intent, and secure-card action. Describe each hit with `{ id }`. |
| A | **regression guard** | `server/inbound/admin-http/routes/trash/__tests__/page-display-kind.integration.test.ts` keeps page display, stored kind, and the existing purge-confirmation labels covered. |
| B | **failing-first** | In `server/inbound/assistant/__tests__/{assistant-system-overlay.unit,overlay-rule-mapping.unit,tools-first-file-polling.unit}.test.ts`, assert that D1 is absent from the overlay and that the shared playbook no longer tells the assistant to use MCP paging, MCP waits, or one generic batch call. |
| B | **regression guard** | Through installed MCP `tools/list`, verify relay-on publishes the cadence, exact nonce, ordering, dedupe, and cancellation rules on `check_messages`. Verify relay-off omits it. Check `read_tool_result` and `wait_for` on that same surface, and inspect `items` guidance on a real batch-capable command via `describe_tool`. Retain the attachment order, shell restrictions, and publish safeguards. |
| C, now | **failing-first** | `content/agent-plugins/how-tovu-works/__tests__/bundled-package.test.mjs` seeds an unflagged `0.2.0` fixture, seeds the real bundle over it, and verifies that the selected installed `plugin.json` parses as `0.2.1` with `alwaysLoaded: true`. |
| C, now | **regression guard** | The bundle test covers retained old revision bytes, workspace-disable, both declared skills, and the rendered size budget. Run the existing reader, daemon RPC, daemon launch, BYOK playbook, and Antigravity argv-budget checks. A playbook body appears once in the effective system prompt even when pinned or chat mode is off. |
| C, after release | **failing-first** | `assistant/__tests__/playbook.unit.test.ts` covers quiet explicit `false` and new-version missing or malformed flags. `assistant-agent-plugin-preflight.integration.test.ts` and `assistant-byok-routes.test.ts` exercise an eligible unflagged or oversized playbook through a real explicit pin and automatic matching. Cover both daemon modes and verify a playbook-only pin leaves a second relevant plugin eligible. |
| C, after release | **regression guard** | Cover trusted legacy `0.2.0` and flagged delivery, trust and activation refusals, the byte cap after notes, ordinary optional pins, one-copy system placement, and explicit access to `build-agent-plugin`. In Jini, exercise later capability preparation and a replacement attempt whose playbook result changes from body to pointer. |

## 5. Build brief

> Start from `origin/fix/jini-0715-wiring` on `codex/27-build`. Use Node 24 and the committed lockfile. Run `npm ci` if dependencies need provisioning. Record the unmodified baseline with the commands below. Use the installed packages and keep dependency manifests and the lockfile intact.
>
> **A.** Edit `apps/website/src/features/trash/tool-registrations.ts` (`trashListDescription`), `apps/website/src/assistant/render-ui-tool.ts` (`renderUiAgentToolCatalog`), and `apps/website/src/features/custom-credentials/credential-save-tool.ts` (`messages.description`). Use the opening sentences and existing registrations in §3. Exercise `surface().executeTool` in the existing `admin-command-surface.test.ts`, parsing the returned hit’s `description` and using `{ id }` for `describe_tool`.
>
> **B.** Edit `apps/website/src/server/inbound/assistant/assistant-system-overlay.ts`, `apps/website/src/server/inbound/assistant/agent-daemon-scope-runtime.ts`, and `content/agent-plugins/how-tovu-works/skills/how-tovu-works/SKILL.md`. `buildBaseSystemOverlay` keeps `{ bashProhibitionEnabled }` and the optional `{ nativeToolAccess }` argument. Remove the old relay option from its test callers, including `plugin-prompt-prefix.unit.test.ts` and `antigravity-argv-budget.unit.test.ts`. In `tools-first-file-polling.unit.test.ts`, use installed `@jini-ai/mcp` exports `assembleRunToolHost` and `createMcpToolServer`. Connect the existing MCP SDK `Client` with `InMemoryTransport.createLinkedPair()` and call `client.listTools()` for relay-on and relay-off. Pass a synthetic 48-character hex nonce to the enabled host and close the transports in cleanup. Move the generic batch assertion to the real `describe_tool` test and preserve the rule’s rationale there.
>
> **C.** Edit `content/agent-plugins/how-tovu-works/plugin.json` and its existing `__tests__/bundled-package.test.mjs`. Use `createTovuAgentPluginLifecycle`, `listInstalledPlugins`, `readBundledAgentPluginDigests`, `preferBundledAgentPluginDigests`, and `readTrustedPluginFile({ plugin, filename: "plugin.json" })` to check the selected install with the public `parseAgentPluginManifest`. Keep flag consumption and the preflight changes in the follow-up below. Tool permissions and existing confirmation flows are outside this build.

Run from the Tovu root. Use the same targeted commands for the baseline and final verification.

```bash
w=apps/website/src
inbound="$w/server/inbound/assistant/__tests__"
composition="$w/server/runtime/composition/modules/__tests__"
runner=(env TSX_TSCONFIG_PATH=apps/site-chat/tsconfig.json node
  --import tsx --import ./development/test-support/composed-bundle-env.ts
  --test --experimental-test-module-mocks)

"${runner[@]}" \
  "$w/assistant/__tests__/admin-command-surface.test.ts" \
  "$inbound/assistant-system-overlay.unit.test.ts" \
  "$inbound/overlay-rule-mapping.unit.test.ts" \
  "$inbound/tools-first-file-polling.unit.test.ts" \
  "$inbound/plugin-prompt-prefix.unit.test.ts" \
  "$inbound/antigravity-argv-budget.unit.test.ts" \
  "$w/server/inbound/admin-http/routes/trash/__tests__/page-display-kind.integration.test.ts" \
  "$w/assistant/__tests__/playbook.unit.test.ts" \
  content/agent-plugins/how-tovu-works/__tests__/bundled-package.test.mjs

"${runner[@]}" --test-name-pattern='playbook' \
  "$composition/agent-daemon-core-rpc.integration.test.ts" \
  "$inbound/agent-daemon-server.runtime-guidance-wiring.unit.test.ts" \
  "$w/server/__tests__/assistant-byok-routes.test.ts"

npm run typecheck
npm run typecheck:admin
```

Lint changed lintable files with `npx --no-install oxlint -c .oxlintrc.json -- <changed TS and MJS files>`. Record baseline failures separately, including catalog failures reproduced from `development/open-bugs.md`. Commit and push by logical unit, following the repo’s cloud timing rule and rebasing immediately before each push. Report the branch, pushed SHAs, and verification results.

### For jini-5e

- **MCP describe and navigation.** In `packages/mcp/src/server/tools/tool-catalog-tools.ts`, add `tool_id: 'id'` to the existing alias normalization and put `describe_tool({"id":"<search hit id>"})` in the published description. Test both spellings through the wire tool. In `packages/agentic/src/core/messages.ts`, put open and bring-up intent in the first sentence of `page.navigate`, within the 300-character preview allowance, and retain the distinction between opening an entity and applying its guidance. Test the published preview and post-navigation verification instructions.
- **Screenshot and publish copy.** Put single-address scope and width reporting in `packages/diagnostics/src/web-evidence/web-screenshot/agent-tools.ts`. Put exact-item scope and overwrite limits early in `packages/cms/src/publish/content/agent-tools.ts`. Describe confirmation according to the effective host policy and cover Tovu’s current `publish/policy` path with a regression guard. Keep the readiness, chosen destination, and verified public URL guidance.
- **Complete the existing delivery interfaces.** Preserve `alwaysLoaded?: boolean` in `packages/core/src/contracts/site/agent-plugins-lifecycle.ts` and project it in `packages/agent-plugins/src/lifecycle/installed-package-index.ts`. In `resolve-agent-plugin-refs.ts`, expose the selected package metadata on the existing success result. In `site/automatic-agent-plugins.ts` and `lifecycle/automatic-use.ts`, carry the host’s per-attempt system-delivered IDs through scoped `start`, `offer`, and capability preparation. Exclude those IDs from duplicate guidance and consent without counting them as ordinary pins. Carry the site’s system text through the existing legacy and offer responses in `packages/daemon/src/http/agent-plugin-preflight.ts`, using an optional `systemGuidance` string. Tovu wires the packages at composition. The existing commit response still accounts for optional guidance selected for launch.

### After Jini release

Wire the projected metadata in Tovu’s `features/agent-plugins/lifecycle.ts`. Update `assistant/playbook.ts`, the site preflight in `assistant-tool-exec.ts` and `assistant-agent-plugin-guidance-rpc.ts`, the pin binding in `assistant-byok.ts`, and the BYOK preflight and turn modules to share the §3 result. Consume `systemGuidance` through `agent-daemon-site-tools.ts`, `agent-daemon-run-start.ts`, and `agent-daemon-run-launch.ts` in the existing overlay path, then remove the late playbook RPC and unconditional rank and pin omissions. Run the after-release cases in §4, using focused cases in `automatic-agent-plugins.integration.test.ts` because the handoff records a baseline spin in the 50-ID case. Remove the corresponding interim routing copy only after testing the released tool descriptions.

## 6. Open questions and risks

- **The Cloud build stages the flag.** The installed parser can read it today. The runtime switch waits for the resolver and scoped preflight to agree on the same attempt’s delivery. Until then, the existing fallback suppression and playbook-only-pin behavior remain observable. Installed MCP also still rejects `tool_id` until the alias fix is released and consumed.
- **Model routing still needs a replay.** Repeat scenario 1b on the fake site and record the first relevant call, argument repairs, calls and elapsed time to the permanent-delete card, and the approve, cancel, and wait outcomes. Use 21–29 calls as the comparison baseline, without a fixed call-count gate.
- **Verification was read-only.** I checked Tovu source, the installed packages and lockfile, and the Jini source checkout. I ran a parser smoke check and an in-memory MCP `tools/list` check. The repository suites and live model replay remain unrun.

Second opinion: Gemini 4 Neon agreed with changes because the Tovu/Jini split was sound, but the original design treated a fallback pointer as delivered guidance, missed the first-sentence preview limit, and labeled existing behavior as failing-first coverage.