# Audit 35 — Mac update can be interrupted by reopening Tovu during install, and shows no progress

- Kind: audit / plan (report only; no source changes)
- Item base: `main` @ `95f5e14dd3` (per the task). This checkout is `3fe0e918c5`; `git diff 95f5e14dd3 HEAD` over the files below is empty, so every line number was re-verified here.
- Primary evidence: `development/open-bugs.md:25-59` (ShipIt log timeline), the Tovu updater code, and the behavioural contract pinned by `apps/desktop/src/auto-update-controller.test.ts`.
- Limit: `@jini-ai/desktop-host`'s source is not in this checkout (`node_modules` is absent; dependency is `^0.7.20`, `package.json:160`, `apps/desktop/package.json:41`). Statements about the Jini controller are read from the Tovu binding and its tests, which exercise the real controller; statements about Squirrel/ShipIt are marked as inference from the log evidence.

## Verdict

Two related defects, one structural and one perceptual:

1. **Structural (HIGH):** nothing in the system records that an install is in progress. The instance-presence mechanism tracks only running Tovu app processes, and the app that requested the install has already exited when ShipIt is doing the work. A Dock relaunch therefore boots a completely fresh updater, re-downloads/re-verifies the cached update, offers "Update ready" again, and on its own quit calls `quitAndInstall` a second time. That second hand-off is the most likely cause of the observed ShipIt interruption (progress lost, install restarts): the log shows the service replaced just after each reopened app exited, but it does not identify the signal sender.
2. **Perceptual (MEDIUM):** the app hides itself while quitting (`apps/desktop/src/main/index.ts:1444-1451`) and there is no progress copy anywhere for the quit → install → relaunch gap. The only copy is the "Update ready" prompt, which promises a restart but not a duration, and the manual-check row that stops at the first notice.

The 7m04s install itself is a separate performance item (`development/open-bugs.md:25-44`) and is not diagnosed here.

## 1. What the code does today (evidence map)

The updater is Jini's lifecycle; Tovu binds it:

- `apps/desktop/src/main/index.ts:650-667` builds `desktopUpdater`. `controllerDeps` supplies `platform`, `pid`, `presenceDir`, `now`, `explainOthersOpen`, `quit`, `log`; `promptUpdateReady` is Tovu's copy.
- `apps/desktop/src/main/updates/desktop-updater.ts:50-66` wraps `createDesktopUpdater` from `@jini-ai/desktop-host/electron/updates` and `createAutoUpdateController` from `@jini-ai/desktop-host/shell/auto-update-controller`.
- `apps/desktop/src/main/boot/boot-sequence.ts:61-63` starts the updater without awaiting it on every boot, via `apps/desktop/src/main/index.ts:1401`.
- `apps/desktop/src/main/index.ts:1472-1523` is the quit drain. `apps/desktop/src/main/index.ts:1492-1497` is the only place the updater is consulted: on the final quit, `finalQuitHeldForUpdate()` may `preventDefault()` so Squirrel can stage.
- `apps/desktop/src/main/index.ts:1525-1527` (`will-quit`) calls `desktopUpdater.willQuit()`, which removes this instance's presence record (`apps/desktop/src/auto-update-controller.test.ts:225-232`).
- The controller's contract, as pinned by the tests (the real Jini controller):
  - `autoDownload = true`; on macOS `autoInstallOnAppQuit = false` (test `:91-97`).
  - The sole instance checks on its first tick, then only after the interval (test `:99-108`).
  - An instance that started later than a **live** sibling never checks (test `:110-115`).
  - A download prompts once per version; a downloaded update stops further checks (test `:153-161`).
  - macOS: the last instance's quit calls `quitAndInstall(false,false)` (test `:184-190`) and holds the quit; a failed hand-off still quits (test `:192-198`); a hung hand-off is bounded by a two-minute stage deadline (test `:251-260`).
  - Quit with another copy open installs nothing (test `:200-209`).
- No single-instance lock: `apps/desktop/src/project-ipc.delete.ts:122-127` states `main.ts` calls no `requestSingleInstanceLock`, and multi-instance operation is a supported premise.
- The only install-related copy: `apps/desktop/src/main/updates/native-notices.ts:16-21` ("Update ready" / "Restart now, or it installs when you quit Tovu.") and `:23-26` (close other copies).
- Manual check copy: `apps/desktop/src/update-check-now.ts:34-37` ("Downloading Tovu X…", "Tovu asks you to restart when the download finishes"), `:47-60`, `:68-78`.
- The Settings row is a thin binding: `apps/desktop/src/renderer/use-update-check.hooks.ts:12-17` documents "The row reads 'Checking…' until main has shown its first notice" and `:18-23` delegates to Jini's `useUpdateCheck`; the state machine is Jini's, not Tovu's.
- There is exactly one other caller of the native updater's install hand-off: `apps/desktop/src/main/updates/site-update-host.ts:43` (`applyStaged` → `updater.quitAndInstall()`). It is not wired in this checkout (only its test imports it), but it shares the same unawareness.

There is **no** install-intent marker, no ShipIt/Squirrel process awareness, and no "update in progress" state anywhere in `apps/desktop/src` (the updates directory contains only `desktop-updater`, `native-notices`, `product-telemetry-boot`, `settings-menu`, `site-update-host` and their tests).

## 2. Findings

### F1 — HIGH: a relaunch during install re-arms the update and hands off again

No component records that ShipIt is installing, so a reopened app behaves as if no update exists:

- Presence is only app pids, removed at the quitting app's `will-quit` (`apps/desktop/src/main/index.ts:1525-1527`; test `apps/desktop/src/auto-update-controller.test.ts:225-232`). ShipIt holds no presence record, so the reopened instance sees no live sibling and checks on its first tick (test `:99-108`).
- `autoDownload` is on (test `:91-94`), so the cached update completes again and `update-downloaded` fires, showing "Update ready" again (test `:153-161`; copy `apps/desktop/src/main/updates/native-notices.ts:16-21`).
- On the reopened app's quit, `finalQuitHeldForUpdate()` (`apps/desktop/src/main/index.ts:1495`) calls `beforeFinalQuit()` again, which on macOS calls `quitAndInstall(false,false)` again (test `:184-190`). Tovu/Jini never kills ShipIt directly. The second hand-off is inferred to be what makes launchd replace the existing ShipIt job and ShipIt report `SQRLInstallerErrorDomain -9`: `development/open-bugs.md:53-54` records the service termination and the cancel error right after the reopened app exited, but says the logs do not identify the signal sender, so this is a strong match, not proof of which Squirrel call did it.
- The only mitigation that exists is incidental: if the reopened app starts while the installing app is still held in `before-quit` (up to the two-minute stage deadline), the presence rule suppresses the new check (test `:110-115`). That merely delays the problem; once the old process exits, the next interval or manual check re-arms it.

Effect: the observed three interrupted attempts, 18m03s request-to-relaunch, and "can lose progress on reopen". It also means the user's ordinary act of reopening the app is itself the trigger, with no warning.

### F2 — MEDIUM (context, not to be "fixed" here): no single-instance lock

`apps/desktop/src/project-ipc.delete.ts:122-127` documents multi-instance as intentional. This audit does not propose changing that; it is why a Dock click becomes a new process that can race the installer, and it is why the guard must work across processes (a file, not memory).

### F3 — MEDIUM: no duration or wait guidance in the update copy

`apps/desktop/src/main/updates/native-notices.ts:16-21` says the update "installs when you quit Tovu" but not that installation can take minutes, that Tovu will be closed, or that reopening during it is unsafe. The others-open box (`:23-26`) explains concurrent copies but not the installer. The owner's 2–3 minute target is nowhere in the copy.

### F4 — MEDIUM: the manual-check indicator ends at the first notice

`apps/desktop/src/renderer/use-update-check.hooks.ts:12-17` documents that the row reads "Checking…" only until main shows its first notice. After "Downloading Tovu X…" (`apps/desktop/src/update-check-now.ts:34-37`) the row is done while the download continues; there is no persistent "downloading" or "installing" state. The state machine is Jini's (`@jini-ai/ui/app-version`), so this is a Jini fix, not a Tovu one.

### F5 — MEDIUM: no actionable failure surface for an interrupted install

ShipIt cancel/`-9`, a killed ShipIt, or a failed bundle swap all end with the app simply closed. On the next launch the app cannot tell "install failed" from "never happened"; it just checks again. `development/open-bugs.md:59` asks for an actionable failure message; nothing in Tovu or the controller produces one today.

### F6 — LOW/MEDIUM: no post-install confirmation and no record of who launched the app

`apps/desktop/src/main/updates/product-telemetry-boot.ts:42-45` only recognises Windows Squirrel relaunch flags (`--squirrel-updated`, `--updated`); on macOS a ShipIt relaunch and a Dock click look identical. `development/open-bugs.md:57` explicitly asks to capture launch initiators. There is also no "Updated to X" state on first launch after an install.

### F7 — LOW: the site-update hand-off is a second, uncoordinated install caller

`apps/desktop/src/main/updates/site-update-host.ts:43` calls `updater.quitAndInstall()` directly from the site-update apply flow, outside the controller and without the hold. Unwired in this checkout, but if it is wired later it can overlap the controller's hand-off in the same way. It should consume the same install-intent state.

### F8 — INFORMATIONAL: the two-minute stage deadline bounds the hand-off, not the install

`apps/desktop/src/auto-update-controller.test.ts:251-260` shows the quit is released after two minutes if Squirrel has not answered. Once ShipIt owns the install, the app is gone and the deadline no longer applies (`apps/desktop/src/main/index.ts:1503-1507` comment). So the deadline is not the cause of the 7m04s; it only prevents a hung `quitAndInstall` call from hanging the quit forever.

## 3. Acceptance (a) — what a relaunch during a pending install does, by code reading

Answer in one line: **it re-requests the update, and on its next quit it starts a second Squirrel hand-off that is inferred to replace/interrupt the running ShipIt (the log shows the service replaced, not which call did it). Tovu code never kills ShipIt itself.**

Sequence (old app already handed off, ShipIt running):

| # | Event | Mechanism | Evidence |
| --- | --- | --- | --- |
| 1 | App quit holds on updater | `before-quit` → `finalQuitHeldForUpdate()` → `beforeFinalQuit()` → macOS `quitAndInstall(false,false)`, quit held | `apps/desktop/src/main/index.ts:1492-1497`; `apps/desktop/src/auto-update-controller.test.ts:184-190` |
| 2 | ShipIt starts; app exits; presence removed | `will-quit` → `willQuit()` | `apps/desktop/src/main/index.ts:1525-1527`; test `:225-232` |
| 3 | ShipIt verifies/swaps for minutes | Squirrel/ShipIt, outside Tovu | `development/open-bugs.md:31-40` |
| 4 | User clicks Dock; new process boots | no single-instance lock | `apps/desktop/src/project-ipc.delete.ts:122-127` |
| 5 | Boot starts a fresh updater | `startUpdaterInBackground()` | `apps/desktop/src/main/boot/boot-sequence.ts:61-63`; `apps/desktop/src/main/index.ts:1401` |
| 6 | No live sibling → first tick checks | presence has no ShipIt record | test `:99-108`, `:110-115`, `:225-232` |
| 7 | Cached update re-completes → prompt again | `autoDownload=true`; `update-downloaded` | test `:91-94`, `:153-161`; `apps/desktop/src/main/updates/native-notices.ts:16-21` |
| 8 | User quits (or clicks Restart) → second hand-off | `quitAndInstall(false,false)` again | test `:163-173`, `:184-190` |
| 9 | launchd replaces ShipIt job; first attempt lost; `-9` possible | Squirrel/ShipIt (inference) | `development/open-bugs.md:53-54` |

The log's "each reopened process logged a Squirrel download completion" and "launchd removed the existing ShipIt service ... followed by the reopened app exiting and a replacement installer starting" matches steps 6–9 exactly. What the code cannot show is which internal Squirrel call kills which process; that needs live verification (section 6).

## 4. Acceptance (b) — smallest guard so a reopened app sees the install in progress and waits or quits without touching it

Principle: the installing app is the only process that knows an install is pending, so it must leave a durable note before it hands off. The note must be:

- written immediately before `quitAndInstall`, best-effort (a failed write must never block the install);
- readable by a fresh process at boot, before the updater starts;
- self-clearing on success (installed version >= noted version) and time-bounded (TTL), with installer liveness checked before an expired note is treated as failed;
- invisible to the presence reaper (it is not a pid record).

Recommended record (Jini-owned, because the hand-off is Jini's):

```
{ "schema": 1, "version": "0.1.44", "fromVersion": "0.1.43",
  "requestedAt": "<epoch ms>", "pid": 12345 }
```

State machine at boot (`appVersion = app.getVersion()`):

| Note | Condition | Meaning | Action |
| --- | --- | --- | --- |
| absent | — | normal | normal boot |
| present | `appVersion >= version` | install completed | delete note; normal boot |
| present | `appVersion < version`, age <= TTL (15 min > observed 7m04s + margin) | installing | do not start updater; show notice; quit (default) or wait |
| present | `appVersion < version`, age > TTL, installer still alive | install is slow, not stopped | keep suppressing the updater; show installing notice; quit (default) |
| present | `appVersion < version`, age > TTL, installer not alive | install stopped | delete note; show failure notice; normal boot |

Layers, smallest first:

1. **Quit-side refusal (must, Jini).** `beforeFinalQuit` returns `false` without calling `quitAndInstall` when the note is fresh and `appVersion < version`. This alone removes the interruption even if the reopened app re-downloaded: the running ShipIt is never replaced. It also covers the `site-update-host` caller if that path is made to use the same state (F7).
2. **Boot-side suppression (must, Jini + Tovu).** While the note is present and not yet proven stale by the liveness check, `start()` does not create/arm the controller and the manual check answers "installing" instead of loading the updater (`loadUpdaterForCheck`). This removes the misleading "Update ready" prompt and the re-download, and it is what keeps a slow install safe once the TTL expires.
3. **User-facing notice (should, Tovu copy).** The boot guard shows one native notice and quits (or offers wait), using the existing no-window app-modal path (`apps/desktop/src/main/updates/native-notices.ts:29-33`, `apps/desktop/src/main/index.ts:1034`).
4. **Failure surface (nice, Tovu copy).** A stale note produces an actionable box and is cleared.

Notes on the design:

- **Wait vs quit.** Default: quit after the notice. Waiting keeps an old-version process alive while ShipIt may swap the bundle under it; that is the riskier state and needs proof that ShipIt tolerates it. If wait is ever chosen, every quit path must still refuse the hand-off (layer 1).
- **Signature checks stay intact.** All layers only decide *whether to start a new check/download/hand-off*. They never touch the downloaded archive, `autoUpgrade`, code-signing verification, or Squirrel's own validation. Layer 1 also guarantees the already-running ShipIt keeps its verification.
- **Detecting a *failed* install** (macOS only): check whether the ShipIt process/launchd job or its state file still exists. At TTL expiry this check is required: an expired note with a live installer stays in the installing state and boot suppression continues; the note is cleared as failed only when the installer is gone. Doing the check sooner than the TTL is an optional refinement. It depends on Squirrel internals and must be verified live.
- **Where the note lives.** Beside instance presence (`presenceDirPath`, `apps/desktop/src/main/index.ts:660`) is natural but the presence reaper's glob must be checked first; otherwise use `app.getPath("userData")` directly. Tovu already has an atomic JSON adapter (`apps/desktop/src/durable-json-file.ts:22-55`).
- **Why not just `pgrep ShipIt`?** It is not testable, matches other apps' ShipIt processes, breaks when the app is renamed/moved, and says nothing about which version is installing. A written note is deterministic and unit-testable; the process check can corroborate it.
- **Why not block the second launch entirely (single-instance lock)?** Multi-instance is an intentional premise (`apps/desktop/src/project-ipc.delete.ts:122-127`), and during the install there is no first instance to lock against anyway (ShipIt is not the app). The guard must be a file, not a lock.

## 5. Acceptance (c) — progress copy for the quit → relaunch gap

The app cannot show UI while ShipIt runs. The copy therefore has three moments: before quit, on reopen during install, and on the next launch after it.

1. **Update-ready prompt (before quit)** — `apps/desktop/src/main/updates/native-notices.ts:16-21`:
   - current detail: `Tovu ${version} is downloaded. Restart now, or it installs when you quit Tovu.`
   - proposed: add one sentence, e.g. `Installing can take a few minutes and Tovu will be closed until it finishes.` Do not promise an automatic reopen unless Squirrel's relaunch is verified.
2. **Reopen during install (guard notice)**:
   - message: `Tovu is installing an update`
   - detail: `Tovu ${version} is being installed. This window will close so the install can finish. Open Tovu again in a few minutes.`
   - one button, `Quit Tovu` (no cancel); no "Restart to update" and no updater start.
3. **Install stopped (stale note, installer no longer alive)**:
   - message: `The update to Tovu ${version} didn’t finish`
   - detail: `Tovu is still ${currentVersion}. Open Settings › Check for updates to try again, or reinstall from the release page if it keeps failing.`
4. **Optional post-install**: on the first launch where `appVersion >= version`, a brief `Updated to Tovu ${version}` notice (or nothing); and if launch initiators are recorded (F6), only claim "updated" when ShipIt relaunched it.
5. **Optional pre-quit system notification** (new `Notification` use; none exists today): `Installing Tovu ${version}… This can take a few minutes.` It persists in Notification Center after the app exits, which is the only way to speak during the gap. It is extra code and permission surface, so it should be weighed against 1.

The manual-check row (F4) should also keep a persistent "Downloading…"/"Installing…" state until the operation finishes; that is a Jini `@jini-ai/ui/app-version` change.

## 6. Acceptance (d) — what a live signed upgrade must measure

Every attempt gets an update ID (version + attempt) and links these records:

1. **Launch initiators.** For every Tovu launch: Dock click, Cmd+Tab/Finder, `open`, login item, or ShipIt relaunch; record argv, parent pid and whether the process was started by launchd/ShipIt. This is the item `development/open-bugs.md:57` explicitly asks for.
2. **Timeline per attempt**, from logs plus ShipIt's stderr: check request, download start/end, `update-downloaded`, prompt shown, Restart/Later answer, quit start, `quitAndInstall` call, app exit, ShipIt spawn (pid), install start, signature-verification start/end, bundle swap, cleanup, ShipIt exit, relaunch request, relaunch, **first usable window** (e.g. main window ready-to-show or first paint, not just process start).
3. **Reopen-during-install run (the bug)**: does a second Tovu process appear; does it check/download; does it call `quitAndInstall`; does ShipIt's pid change; does `-9` appear; how much install time is repeated; is the final install longer than an uninterrupted one; any bundle-swap-under-running-app symptoms.
4. **Reopen-during-install run (with the guard)**: reopened app shows the notice; no check/download; ShipIt pid unchanged; install duration equals the uninterrupted baseline; the reopened app quits without a hand-off.
5. **Machine conditions**: idle vs busy disk, CPU time and disk reads/writes per ShipIt pid, archive file count (20,419) and bytes, free space, and the app/OS versions. Compare a first attempt with a retry, and Dec 5 (36s) with Dec 12 (7m04s, `development/open-bugs.md:31-40`).
6. **Signature/Gatekeeper evidence**: `codesign --verify` on the installed bundle, no Gatekeeper prompt, and the ShipIt log lines that show signed-resource verification happened before the swap. Every run must show verification was not skipped.
7. **Pass criteria**: restart confirmation → usable window in 2–3 minutes with the download already complete (`development/open-bugs.md:44`); zero lost attempts when the app is reopened during install; an actionable message when an install stops.

No export of the machine's local logs without consent and with personal paths removed (`development/open-bugs.md:29`).

## 7. Fix plan in small independent units

Ordered by dependency; each unit is independently shippable and testable. Jini units follow the "Jini First" rule (AGENTS.md): the lifecycle knowledge belongs in `@jini-ai/desktop-host`, Tovu keeps copy and thin wiring.

| Unit | Owner | Change | Tests | Depends on | Risk |
| --- | --- | --- | --- | --- | --- |
| U1 | Jini | Install-intent record module: write/read/clear, TTL, version comparison; injected fs + clock. | New unit tests: write, fresh read, cleared when `appVersion >= version`, stale after TTL, corrupt file treated as absent. | — | Low; pure module. |
| U2 | Jini | Controller: write the record immediately before `quitAndInstall`; `beforeFinalQuit` refuses to hand off while it is fresh; expose `installState()` (`none`/`installing`/`stopped`) and clear on `start()`. | Extend `apps/desktop/src/auto-update-controller.test.ts` style: a second `beforeFinalQuit` during a fresh install calls no `quitAndInstall`; success clears; stale reports stopped; existing `:163-190` unchanged. | U1 | Medium; touches the quit path. |
| U3 | Jini | Updater lifecycle + manual check: expose the install state through `DesktopUpdater`; `createUpdateCheckNow` answers "installing" instead of loading the updater. | Lifecycle tests (Tovu's `apps/desktop/src/main/updates/desktop-updater.test.ts` harness style) + `update-check-now` cases. | U2 | Low. |
| U4 | Tovu | Boot guard: a port (`installState`) read before `startUpdaterInBackground`; on `installing` show the notice and quit without starting the updater; on `stopped` show the failure notice and continue. | `apps/desktop/src/main/boot/boot-sequence.test.ts`: guard runs before updater start; updater not started when installing; continues when stopped. `apps/desktop/src/main-updater-wiring.test.ts` for the entry wiring. | U2, U5 | Medium; boot order matters. |
| U5 | Tovu | Copy in `apps/desktop/src/main/updates/native-notices.ts`: the install-in-progress notice, the stopped notice, and the duration sentence in the ready prompt. | `apps/desktop/src/main/updates/native-notices.test.ts` for exact strings and button sets; no cancel button on the installing box. | — | Low. |
| U6 | Tovu | Guard the site-update hand-off (`site-update-host.ts:43`) with the same state when it is wired. | `apps/desktop/src/main/updates/site-update-host.test.ts`: refuses while installing. | U2 | Low now, matters later. |
| U7 | Jini | Manual-check UI keeps "Downloading…"/"Installing…" until done (F4). | Jini `app-version` hook tests. | U3 | Low. |
| U8 | Jini (optional) | Relaunch-after-install and/or post-install "Updated to X" notice (F6). | Controller tests for the relaunch flag; Tovu copy test. | U2 | Medium; macOS relaunch semantics need verification. |
| U9 | Tovu (only if Jini cannot take U1–U3 now) | Tovu-only note in `userData` via `durable-json-file.ts`, written after a held final quit, read at boot; add an entry to `ADS-memory/.local-artifacts/tovu-to-jini-extract/SURVEY.md`. | Same Tovu tests as U4/U5. | — | Medium; duplicates Jini lifecycle knowledge, must be extracted later. |

Live verification (U10, owner machine, cannot run in CI): the measurement matrix in section 6 on a real signed upgrade, including one reopen during install. The fix should not be called done from unit tests alone.

## 8. What could not be verified in this checkout

- The Jini controller/lifecycle implementation (`@jini-ai/desktop-host` not installed here). Its behaviour is taken from Tovu's tests, which drive the real controller, and from copy/comments; exact internals (ShipIt invocation, Squirrel events) need Jini source and a live run.
- Whether ShipIt tolerates the app running during the install (decides "wait" vs "quit").
- Whether the app is relaunched automatically after install on macOS, and how that launch is identified.
- The exact ShipIt state files/locks on macOS that a guard could read to detect a live install (for the stale-note refinement).
- Which Squirrel call terminates the previous ShipIt instance; the log evidence shows it happened, not which call did it.
