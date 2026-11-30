# T46 round 3 — CLI recovery and override boundaries

Status: implementation contract; cloud execution and independent acceptance pending.

CR-R03 / ADR-023 §2: folder boot must guard the site schema before opening, then restore interrupted dataModule snapshots before any content migration. Reuse the existing host recovery owner through a required `BootSiteDirDeps.openRecoverableContentDb` port. That operation owns opening, closing before restore, reopening, and cleanup if recovery fails; it returns one live handle without migrating, seeding or repairing. The caller owns that returned handle and closes it if migration, repair, stamping, workspace resolution or vault normalization fails. Normal composition uses the same recovery operation before its existing migration/seed/repair steps. Shared recovery algorithms remain in today's published Jini APIs.

Test contract: real legacy SQLite files with durable journal entries and pre-attempt snapshots; prove restoration removes partial DDL, recovery precedes runner adoption, schema stamping follows migration, folder boot does not seed demo workspaces, the old connection is closed before reopening, and missing snapshots/scan errors/reopen failures prevent later boot effects without leaking a connection. Preserve existing schema guards and non-SQLite boot behavior. Add tests before production changes; no execution in this dispatch.

SEC-003-04 / CR-R10: reject null database/store overrides and non-string or blank workspace IDs with the existing typed ValidationError before storage effects. Preserve legal paired/absent overrides and the existing pairing message, without echoing supplied values. No identity architecture or package changes.

SEC-003-06: preserve the 1..65535 accepted range and flag > config > validated environment > 3000 precedence. After successful selection, stderr must identify a winning config.json.port and warn for ports below 1024 regardless of source. An overridden config does not warn; invalid ports do not emit selection notices. Keep startup stdout and its launcher contract unchanged. No root refusal or privilege escalation instruction is introduced. Implement as a CLI-specific selector with an injected warning sink, using the existing warning prefix.

## Implemented source

- `apps/website/src/server/runtime/composition/open-site-content-db.ts:32,53`: normal composition and the new folder port use one extracted recovery owner. Migration/seed/repair remains in the normal opener; recovery alone never demo-seeds a folder install.
- `apps/website/src/server/runtime/composition/site-dir.ts:16`: production binding supplies the required recovery port to every folder consumer.
- `apps/website/src/platform/site-dir/boot-site-dir.ts:140–152`: schema guard → host open/recover → existing migration/preparation/stamp sequence. Recovery refusal maps to SiteCorruptError; later failures close the returned handle.
- `apps/website/src/platform/db/sqlite/content-db.ts:79`: native connection initialization now closes the handle if a PRAGMA or Drizzle setup throws before returning it. This also covers partial recovery reopens. Existing SPEC-033 busy-timeout rationale is retained.
- `apps/website/src/server/runtime/composition/site-deps/overrides.ts:108`: null handles, non-string/blank workspace IDs, and incomplete pairs throw typed ValidationError without echoing values. `deps.ts:72` already invokes this guard before hydration/storage/composition effects.
- `apps/website/src/cli/commands/serve-port.ts:30,39`: existing port parser/precedence plus file-selected and privileged-port warnings; `serve.ts:343` uses it before host binding/lifecycle composition. Notice output uses stderr. Startup stdout is untouched.

## Test evidence prepared

55 new cases, written before their respective production behavior changes; exact names and before-change reasoning are in root `CODEX-REPORT.md`. Recovery uses actual temporary SQLite files, legacy chain, online snapshots, and durable Jini migration journal entries. Connection recording wraps the native opener; injected failures affect that dependency, not the module under test. Override tests include the actual createSiteRouteDeps entry point with injected effect sentinels. Port tests use an injected warning sink and one stderr boundary capture. Existing terminal-output/store-port fixtures only gain the required dependency.

No tests, builds, installs, typechecks, servers or git writes were run. Read-only `git diff --check` passed. No executed red/green or current acceptance is claimed. Graph discovery tools were unavailable, so discovery used scoped file reads and rg. The checkout omits the mandatory bootstrap and architecture files; the dispatch explicitly permits proceeding without bootstrap, and sections 13/14 plus project memory were read from the original read-only ADS-memory tree.

## Remaining boundaries

The first round-2 NEXT SLICE now has prepared source remediations for CR-R03, SEC-003-04 / CR-R10, and SEC-003-06. Independent review/cloud closure is still owed. The following are unchanged: the High/default-credential shipping gate, other terminal-output diagnostics, launcher startup encoding, frozen-layout and template serialization drift, feature packet acceptance, identity/package owner gates, plugin/identity inspections, embed product gates, admin reconciliation and skipped review windows.

The reused recovery audit line still interpolates database/snapshot paths and plugin IDs. Add it to the next terminal-output boundary pass together with boot errors, port-validation errors, schema guard, reader errors and the startup line; the earlier provenance-warning fix is not universal terminal safety. Recovery failures now present as SITE_CORRUPT on folder boot (exit 5); the ordinary opener still propagates recovery errors unchanged. Native snapshots are neither deleted nor silently bypassed when recovery fails. Recovery remains boot-only; no live/concurrent restore contract is introduced.

No Jini implementation or dependency change was needed. Existing shared recovery/restore APIs are reused; schema/migrations, coverage settings, ratchets, workflows and accepted CJS coverage decisions are untouched. The next cloud/reviewer work is listed in CODEX-REPORT.md; historical failed reviews and human gates remain intact.
