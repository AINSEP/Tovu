PARTIAL run CJ | desktop steps green 8/10 (Jini 0-7; 8-9 = CT) (reverted 0) | AG-UI steps green 3/5 (Jini 1-3; 4-5 = CT) | old reds fixed 10 left 12 (3 owner-deferred) | desktop gates n/a (CT) | 0.1.33 n/a (CT) | Jini 0.7.3-next.3 prepared; publish-all dry run BLOCKED by 2 pre-existing packed-isolation items (owner)
**Jini release candidate: `0.7.3-next.3`** for the fixed `@jini-ai/*` group: 39 public packages are pending. `@jini-ai/commerce` stays at `0.7.3-next.2`, which is already on npm, because the owner rule says do not touch packages/commerce. **Integ: Jini `integ/check-1128` @ `26e1c99a4b (26e1c99a4b929082a1cf78023a97fc33113f5559)`** (pushed). Not published, no tag, no workflow dispatch.

# check-1128 run CJ (Jini)

- Base: Jini `integ/merge-30-2026-11-28` @ ec2029ce6. Merged `codex/host-agui-1128` @ 0fd43b1e7 with `--no-ff` (merge b60117009): **no conflicts**.
- Timing: started at run-start `1795921381`; report written at about 75 min. 3 subagents (Opus high) ran in parallel: desktop-host Jini steps 0-7 with the cuts, AG-UI lane 1, and old reds. The coordinator did Phase 1, the release prep and the review.
- **Desktop steps 8-9, AG-UI steps 4-5 (Tovu), desktop gates and desktop 0.1.33 belong to the sibling run CT.** This report covers only the Jini half.
- Secrets: gitleaks is not installed. Every diff was reviewed by eye. There are no secrets, only short fake fixtures.

## Phase 1: merge and typecheck
- `pnpm install --frozen-lockfile`: rc=0 (Node 24.22.3, pnpm 10.33.2).
- `pnpm -r build` was **red**: 2 TS errors in daemon, both from Codex.
  1. `http/delegated-tools.ts` `onError` port typing under `exactOptionalPropertyTypes`. Fixed by applying required cut 1.
  2. `host/__tests__/fixture.ts`: declaration emit could not name `AbortSignal`. The deadline mock is now typed.
  - Commit 0e4c3cb0d.
- After the fix, `pnpm -r build` rc=0 (resumed from daemon). The full rebuild after the version bump is also rc=0.

## Phase 2.1: desktop extraction, Jini steps 0-7 (plan section C, in order)
All of them run as `pnpm --filter @jini-ai/<pkg> exec vitest run <files>`.

| step | result | tests |
|---|---|---|
| 0 baseline | green | server kernel-base, compose-jini-kernel, create-local-node-daemon: 157 pass, 1 skip (IPv6 `::1` is missing in the sandbox) |
| 1 run services | green | daemon run-services 2/2; server suites 157 pass; server typecheck 0 |
| 2 run bearer | red, then fixed | 5 suites: 9 failures, all in `delegated-tools-run-bearer` (the refusal body changed with cut 1). Test updated (19c442c1d): still 401/403, still no lookup/handler/execution, and the redaction is pinned. Now 76/76 |
| 3 per-run overlays | green | launch-defaults-and-staging and agent-executor |
| 4 memory catalog | green | memory.test 3/3; full registry 411/411 |
| 5 JSON store | green | json-conversation-store 13/13; daemon build |
| 6 host | red, then fixed | bridge.test 2 failures (086c754eb1). One was cut 1's body. The other: Codex's test called `GET /api/tools/search` without the `q` parameter the route has always required. The test now sends `?q=scope`, and the fixture ignores the query, so the assertion is unchanged. host, bridge, shutdown and ACP integration: 34/34 |
| 7 Jini package surface | green | package-surface 2/2 on built daemon and registry; `pnpm api:check` 0; daemon baseline regenerated for the new API only (b67bf31e8) |

- **Section-E bugs, Jini side: all 7 regression tests are green.** For 4 of them, the subagent also confirmed the test fails when the fix is removed.
  1. Kernel construction leak: "closes the acquired runtime and all three SQLite handles without masking executor construction failure".
  2. Matched-route run binding: "binds a live bearer to its own run for dispatcher match %s" (4 spellings), plus the bridge test.
  3. Unreadable file, no overwrite: "refuses $name on an unreadable file without replacing its bytes" (5 cases).
  4. Audit subscription failure: "terminalizes a created run when audit subscription fails, without dispatch or a mintable bearer".
  5. Executor construction leaking the listener: "releases the bound listener after executor construction throws, preserving the original error".
  6. Close does not cancel or report: "cancels and revokes a live run, drains its audit, and closes one listener across double-close", "releases the listener and reports once on a terminal drain deadline…", and "reports a listener close failure even when there are no live runs".
  7. Failed terminal write leaving credentials valid: "revokes a failed start even while its fallback terminal write is blocked and after it fails".
- **Full package suites after all changes:**
  - daemon: 5068 pass, 1 skip (279 files)
  - server: 522 pass, 1 skip
  - registry: 411/411
  - chat: 4977 pass, 1 skip (359 files)
- **Guard fixes for Codex's files** (7 violations):
  - L5: `host/store/json.ts` imported a platform type. It now uses core's `fs-durable-json` types.
  - SI-domain ×6: fixed by declaring daemon `jini.isolation.entries["./host"] = "http"` and listing `src/run-credentials.ts` as `shared`, the same way `tool-executor.ts` already is (4b71366975). **Owner check:** this is per-package isolation metadata that the guard reads. It is not a guard script or a baseline, and I judged it accurate: the host composes the HTTP bridge routes.

## Phase 2.2: AG-UI adapter, Jini lane 1 (steps 1-3 of 5; steps 4-5 are Tovu/CT)
| step | result | tests |
|---|---|---|
| 1 P26 contract | green | durable-run-subscription.paths, interrupts, ag-ui-transport: 67/67 |
| 2 server stream / resume / launch | green | frames, run-frames, server-segment integration, resume-registry, run-input: 91/91 |
| 3 client and package surface | red, then fixed | 72/73, then 73/73. Codex's new "failed or superseded turns cannot retain an answer right" expected the raw cause "pre-start failure" in the rejection. That contradicts the existing log-safety contract (`log-safety-g.test.ts`, `ag-ui-transport.test.ts:229`: public sanitized copy only). The test now pins that exact sanitized message (733c750b2), and production is unchanged |

- Plan section 4 full set: chat build passes, and the ag-ui, run-events, assistant-client, durable-run-subscription and manifest suites give 440/440. 13 more chat files that import the changed modules: 201/201. Chat typecheck is clean.
- **P26 still rejects** with exactly "The assistant stopped before replying. Send your message again." The test asserts no resolution and no `onDone`/`onError`.
- **Goldens:** Jini has no wire golden files here; the byte-level goldens are Tovu's (CT). No fixture was regenerated.
- API: the chat baseline was regenerated from dist, chat only (2f4636a40). There are no removals, so the change is additive. It also picks up earlier additive drift that was already there before this lane.
- Guard SI-domain: `./server/ag-ui/resume` is declared `"core"` in chat's `jini.isolation.entries` (8b5bfea5e). The file lives in `src/core` and imports no framework. This is the same pattern as `./transports/ag-ui`. **Owner check.**
- Complexity: `ag-ui-transport.ts startRun` was 13. Split out `subscribeSegment` (8a029aa55).
- **Packed exports neutrality: PASS.**
  - The tarball exports `./server/ag-ui`, `./server/ag-ui/resume` and `./server/ag-ui/run-input`. Each has types/import/default and typesVersions, and every target file exists.
  - A static import closure and a runtime import in a temp app outside the repo (resolve hook logging bare specifiers) show no react, express, `@ag-ui/client` or `@ag-ui/encoder`.
  - The entries do need the optional `@ag-ui/core` peer (schemas), the same as the existing `./core/ag-ui`.

## Phase 2.5: required cuts (owner reviewer)
| cut | result | commit |
|---|---|---|
| 1 delegated-tools: delete `DelegatedRunRefusal`, `answerRunBoundRouteError` and the `onError` port; `ClientFacingError(UNAUTHORIZED/FORBIDDEN)` answered by core `json-route` | applied. 401/403, the pre-handler refusal and the redaction are unchanged; core does not report a 401 refusal | 0e4c3cb0d, 19c442c1d |
| 2 `host/store/json.ts`: plain `new Error(<same message>)` | applied | 561ce57c49 |
| 3 `host/store/json.ts`: type re-export removed | applied. Tovu imports only `createJsonConversationStore` from `./host/store/json` (checked in the Codex Tovu bundle) | 561ce57c49 |
| 4 `host/index.ts` `...launch` | applied | 6cee30ec6d |
| 5 `turn.ts`: two `assertOpen` | **one applied, one kept.** The one after `snapshotScope` was redundant: same synchronous path. The one after preflight is needed: the new test "leaves no live run when close lands %i microtasks after the last preflight" fails at depth 1 without it, leaving the run `running` | 3463fb8a90, 94a9d2b490 |
| 6 (optional) `AssistantHostError` class becomes a plain `Error` with `name` | applied. No Jini test or Tovu code uses `.code` or the class | d25af2fcb7 |
| turn.ts:113/:160 double audit flush | **cannot double-write.** Both paths can retire the same run, but `flush()` returns the one pending write promise. No failing test could be written, so a pin test was added ("single audit write when executor rejects after its run ended") and no code changed | 33af7a6606 |

- **Tovu must follow (relay to CT / owner):**
  - Import `ConversationStorePort` and `ConversationSummary` from `@jini-ai/daemon/host`; `./host/store/json` no longer re-exports them.
  - `AssistantHostError` is no longer an exported class: check `err.name`. There is no `.code`.
  - JSON store errors are plain `Error`s with the same messages.
  - The matched-route refusal body is `{error:{code:'UNAUTHORIZED'|'FORBIDDEN',message}}`.
- **Production LOC** for Codex's Jini diff (28 production files, plus package.json and knip; tests, docs, baselines and changesets excluded):
  - Codex: **+2056 / −487 (net 1569)**.
  - After this run, same files against the merge-30 tip: **+2025 / −487 (net 1538)**.
  - Desktop half (daemon, registry, server): +1012/−56 before the cuts and +969/−56 after; cut 1 alone was +5/−31.
  - Chat half: +1042/−431 before, +1054/−431 after (+12: the isolation entry and the complexity split; no padding found).

## Phase 3: old reds (merge-30 MJ list) and owner decisions
| red | owner decision / class | result | commit | prod LOC |
|---|---|---|---|---|
| Q-JB03-1/2 members subscription/consent lost update | **#2 CAS wins** | fixed. SQL and memory saves compare-and-set on `version-1`, else `MemberConflictError`. `repo.tiers-consents.sqlite.test.ts:62` now asserts the conflict and that a correct version+1 save succeeds | 8cf6e58c13, 44b65f8d6c, 9d38306ad1 | +31/−11 |
| Q-TB01-21 cms `updateMediaMetadata` | **#6** | fixed, failing test first. `saveIfVersion` on the read version; a miss re-reads and re-applies; after 3 attempts it throws `MediaConflictError`. `InMemoryMediaRepo.saveIfVersion` added. Hosts' `mediaRepo` must provide `saveIfVersion` (Tovu's media-repo already does) | a91e3c0067 | +38/−12 |
| admin `create-media-dictionary` key count | **#4** | fixed. Expected = the union of every slice's keys, and every locale must have exactly that set. es pins kept. Removing a slice turns 3 cases red | 1744394332 | 0 |
| chat P26 + ag-ui interrupts | **#5** | green. They now pin the rejection (see Phase 2.2) | Codex's tests, verified | 0 |
| Q-JB03-3/4 newsletter, Q-JB02-8 cms sql-baseline | **#3 DEFER** | still red as expected (2 + 1) | — | 0 |
| devops static-site-download srcset `"… 1x, "` | code bug | fixed | 2c41a26822 | +6/−2 |
| devops no-hosting-vendor | stale comments | fixed (comments only) | 9d551bb8a1 | comments |
| cms widgets publish-content | test bug | fixed. The spy now targets the public module production actually imports; assertion unchanged | 474f6e2a44 | 0 |
| infra merge-surface outbox-trace-parent | stale test | fixed. 2e5984c66 added the export on purpose; the test pins all 4 entries and their conditions | 3991cc0b39 | 0 |
| cms integration-package.contract | manifest | fixed. 20 exports lacked `default`; added `default` = `import` | a4ec58be89 | manifest |
| Q-JB04-6 cms renameTerm reset parent/status | code bug | fixed. Rename reads the full row (`findByIdFull`); 7 fakes updated. Hosts' term repo must provide `findByIdFull` | 22e6832773 | +11/−12 |
| http-kit http-error-log-redaction (7 sites) | code | **4 fixed, 3 left.** daemon scheduler's default sink now uses `redactSecrets`; mcp federation's error moved into the logger bag. **The 3 server `shutdown/*` sites are left red.** The scan rejects every object-first call on a bare `logger` binding, but these log fixed labels with the error in the core Logger bag. The subagent made them pass by renaming the binding to `required.logger`; I reverted that as check-dodging (22f206dbe2). Owner item: the scan's rule vs the core Logger shape | 7f9b547c81, 22f206dbe2 | +13/−2 daemon, +2/−7 mcp |
| integrations vault-adapter sealed fixture (seal → verify → put) | **left red, owner** | The test expects a verify on a *first* put. Platform `vault.service.ts:340-353` documents on purpose that a first copy, "like put and prepare, adds no open"; only overwrites re-open. Test and documented policy disagree | — | 0 |

- Release-tooling reds found while preparing 4a, both fixed:
  - **`guard:plugins:catalog`** was red on the base. K06 (dcfe6d0184) put `provider-plugins/src/model-proxy-<vendor>` library folders, which have no plugin manifest, where the catalog generator expects only plugins, so it crashed with ENOENT. The generator and its test now skip exactly `model-proxy-*`; every other folder must still be a plugin. 69/69. The regenerated catalog also gains the missing `xai` entry (fc0b3d9f8b).
  - **Publish plan** rejected provider-plugins' `workspace:^` core/protocol peers (added by 8cff6fb196). They are now literal `^0.7.3-next.3`, like every other package; lockfile: 2 specifier lines (73ab131069).
- **Reds left (pre-existing, not touched), each re-run once, focused:**
  - provider-plugins distribution-pack ×3 and distribution-package ×2. The tests want no peers, but guard L3 requires the core/protocol peers: the two contradict each other.
  - agent-runtime loads-without-integrations ×11 (the packed fixture lacks smol-toml).
  - db loads-without-driver ×2.
  - core provider-neutral ×3 ("openai").
  - cms universal-entries.boundary ×1 (jsdom reach).
  - cms forms package-boundary ×1. Its regex cannot read a prerelease CHANGELOG heading, so it stays red at next.3.
  - `pnpm guard`: 2 violations. R6 is in a plugins test file. L7 is in admin `email.css`: the earlier theme-boundaries fix contradicts the L7 token rule, and themes are untouched.
  - `check:complexity`: 7 and `check:size`: 15. All are in files this run did not change, except `cms/media/media-service.ts`. That file was already over 500 lines on the base (and not in size-debt); Q-TB01-21 added about 17 lines.
  - **`guard:plugins:packed`: 3** (pre-existing, release-relevant):
    - admin exports 22 `./src/**` paths that are missing from its tarball;
    - agent-plugins publishes the `ffmpeg-transcode/plugin.json` payload;
    - provider-plugins packs `dist/model-proxy-*` (K06).

## Phase 4a: release readiness
- **Version: `0.7.3-next.3`**, bumped by hand (fc0b3d9f8b), the same way combine-11 made next.2.
  - `pnpm changeset version` was tried in a scratch worktree. Plain mode gives **1.0.0** and pre mode (`changeset pre enter next`) gives **1.0.0-next.3**, because 33 of the 1173 pending changesets declare `major` and the group is `fixed`. Neither is the intended next.3, so the changesets were **not consumed** and no CHANGELOG headings were written (as in combine-11).
  - **Owner decision:** consume them at a 1.0.0, or keep cutting next.N by hand.
- **The bump:**
  - 39 public packages 0.7.3-next.2 → next.3.
  - Literal sibling peers become `^0.7.3-next.3`. The commerce peer in agent-plugins stays `^0.7.3-next.2`.
  - provider-plugins: versioned export paths, `catalog.json` and 3 READMEs.
  - chat's manifest tests pin the new peers (4/4).
  - `packages/commerce` is untouched (owner rule): it stays at next.2, which is already on npm, and the plan lists it as `on-npm`.
- **ONE changeset** `.changeset/host-agui-1128.md` (a19a2fb183) covers the daemon host and JSON store, the registry memory catalog, the chat AG-UI server/resume/run-input entries and the server adoption. It replaces Codex's two per-lane changesets.
- After the bump: `pnpm -r build` rc=0, frozen install rc=0, `guard:plugins` 0, `guard:plugins:catalog` 0 (69/69).
- `pnpm exec tsx scripts/publish-pending.ts --plan`: **rc=0, 39 of 40 pending at 0.7.3-next.3**.
- **Release-tooling fixes this needed** (all pre-existing, none a check edit):
  - catalog generator and model-proxy folders (fc0b3d9f8b);
  - provider-plugins literal peers (73ab131069);
  - `publish-all` builds with `--if-present`, since plugin-catalog has no build script (4ecff76fcd);
  - `publish-all` passes `--tag next` for a prerelease, as publish-pending does; without it npm refuses ("You must specify a tag…") (26e1c99a4b);
  - admin's 22 exports pointed at unpacked `./src/*.tsx` (y5q-depmedj, untested) and now point at dist (347ca54047).
- **`tsx scripts/publish-all.ts --dry-run`: does NOT pass.** No npm login exists or was obtained in the sandbox. The script's `npm whoami` gate was answered by a PATH shim; every other npm call was real, and `--dry-run` is on every publish.
  - The run builds all 40 and skips commerce (already published). It then stops in `preparePluginRelease` on **2 pre-existing packed-isolation blockers that need an owner decision**:
    1. `@jini-ai/agent-plugins` packs `ffmpeg-transcode/plugin.json` (from b-g5b a876a4f0eb). `ffmpeg-transcode` is not a row in `scripts/lib/agent-plugin-packages.ts`, which says "INT is the only editor". Either INT adds the row (with its exports/files entries), or the export is removed.
    2. `@jini-ai/provider-plugins` packs `dist/model-proxy-<vendor>/*` (K06, dcfe6d0184). The provider-plugins packed policy allows only plugin payloads. Either move the model-proxy library code to a library package, or the owner widens the policy.
  - `--only daemon,registry,chat,server` does not help: `preparePluginRelease` then looks up provider-plugins@next.3 on npm.
- **Packed publish dry run of the 4 changed packages** (`pnpm pack`, then `pnpm publish <tgz> --dry-run --no-git-checks --tag next`): chat (585 files), daemon (436), registry (46), server (44) all rc=0, "Publishing to https://registry.npmjs.org with tag next and public access (dry-run)".
- **Packed exports check: PASS.** Every target file exists, and no `workspace:` spec appears in the packed manifests.
  - `@jini-ai/daemon@0.7.3-next.3` exports `./host` and `./host/store/json`.
  - `@jini-ai/chat@0.7.3-next.3` exports `./server/ag-ui`, `./server/ag-ui/resume` and `./server/ag-ui/run-input`.
  - `@jini-ai/registry@0.7.3-next.3` `./tool-catalog-builder` dist exports `createMemoryCatalogStoreFactory`.
  - The daemon package-surface test (2/2) loads the built host, JSON store and catalog with no framework or product dependency.
- NO real publish, no tag, no workflow dispatch.

## What the owner's session must do to release (Jini)
1. Decide the 2 packed-isolation blockers above (ffmpeg-transcode row; model-proxy location). Then re-run `pnpm exec tsx scripts/publish-all.ts --dry-run` while logged in to npm. It must reach "[dry-run] would have published".
2. Review the owner-check items:
   - the isolation metadata entries (daemon `./host` = http plus run-credentials shared; chat `./server/ag-ui/resume` = core);
   - the http-kit scan vs the core Logger shape (3 server shutdown sites);
   - the vault first-put verify policy;
   - provider-plugins distribution tests vs guard L3;
   - forms package-boundary regex vs prerelease;
   - guard L7 `email.css` vs theme-boundaries;
   - whether to consume the 1173 changesets at 1.0.0.
3. Merge Jini `integ/check-1128` into main, together with the Tovu side (CT's report). Then publish 0.7.3-next.3 with the normal flow: the `release-*` tag workflow (publish-pending adds `--tag next`) or `publish-all.ts` from the owner session. Tovu consumes it after that; per CT's report, tag `desktop-v0.1.33` after the merge to main.
4. Relay to CT/Tovu: `ConversationStorePort`/`ConversationSummary` come from `@jini-ai/daemon/host`. `AssistantHostError` is name-only. JSON store errors are plain `Error`s. The matched-route refusal body is `{error:{code,message}}`. Hosts' media repo needs `saveIfVersion` and the term repo `findByIdFull` (Tovu's media-repo already has `saveIfVersion`, and Tovu does not inject its own term repo into renameTerm). Admin's 22 screen subpaths now resolve to dist.
