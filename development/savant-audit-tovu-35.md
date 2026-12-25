# Audit 35 — Mac update can be interrupted by reopening Tovu during install, and shows no progress

- Kind: audit / plan (report only; no source changes)
- Item base: `main` @ `95f5e14dd3` (per the task). This checkout is `3fe0e918c5`; `git diff 95f5e14dd3 HEAD` over the files below is empty, so every line number was re-verified here.
- Primary evidence: `development/open-bugs.md:25-59` (ShipIt log timeline), the Tovu updater code, and the behavioural contract pinned by `apps/desktop/src/auto-update-controller.test.ts`.
- Controller reference: the published `@jini-ai/desktop-host@0.7.20` artifact pinned in `package-lock.json`. Native installer behavior still requires a signed macOS run.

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

**Proposed macOS contract.** Jini owns the shared install intent and evaluates the same transitions at launch, before loading the updater for a manual check, and at final quit. Keep the intent in app-scoped durable storage outside the instance-presence records. Record the attempt ID, source and target versions, and request time. Claim the intent atomically before calling the native handoff. If the claim fails because storage is unavailable, report a recoverable failure and allow quit without handing off.

Evaluate the rows in order. Compare the running and target versions using release version ordering. The 15-minute TTL triggers a liveness probe scoped to this app's installer attempt. A failed or inconclusive probe means unknown.

| Condition | Shared transition | Launch | Manual check | Final quit |
| --- | --- | --- | --- | --- |
| Intent present, running version at or above target | Clear that attempt's intent | Start normally | Check normally | Apply normal quit policy |
| Confirmed failure recorded for the current attempt | Clear its active intent and keep a one-shot coded recovery notice | Show recovery notice and continue | Report failure and allow retry | Allow quit without a handoff for that attempt |
| No intent or pending recovery notice | Idle | Start normally | Check normally | Apply normal quit policy |
| Older running version, intent age at most 15 minutes | Keep intent | Show installing notice and quit without starting updater | Return installing without loading updater | Return false without another handoff |
| Older running version, intent older than 15 minutes, installer alive | Keep intent | Show installing notice and quit without starting updater | Return installing without loading updater | Return false without another handoff |
| Older running version, intent older than 15 minutes, liveness unknown | Keep intent and re-probe on a later evaluation | Show pending status and quit without starting updater | Return pending without loading updater | Return false without another handoff |
| Older running version, intent older than 15 minutes, installer confirmed stopped | Transition that attempt to the recovery state above | Show recovery notice and continue | Report failure and allow retry | Allow quit without another handoff |

Clear or roll back only the matching attempt. If another process changes the intent during a probe, re-read it before acting. The launch check runs before the controller is armed. The guard leaves native signature verification in place. A held quit or expiry of the two-minute stage deadline supplies no proof of installer completion or failure.

The published controller's `startInstall` already catches synchronous `quitAndInstall` throws, cancels the fallback timer, logs the error and returns false so the current quit can proceed. Extend that catch to roll back the matching intent when the failure confirms that no installer took over. Persist the one-shot recovery outcome separately from the active intent, with proposed code `UPDATE_HANDOFF_FAILED`. Use `UPDATE_INSTALL_STOPPED` for an expired attempt whose installer is confirmed stopped. An ambiguous error retains the intent for liveness resolution. The same controller must mediate the site-update handoff if that caller is wired.

**Minimum regression cases for the future Jini change**

- Confirmed synchronous failure: make the native handoff throw before takeover. Assert final quit returns false, the stage timer is canceled, and a fresh controller sees no active intent. Assert the recovery code is delivered once and a subsequent manual retry reaches the updater.
- Slow install: use a fresh controller on the older version and advance the clock beyond 15 minutes. For alive and unknown probes, assert the intent survives launch, manual check and final quit, with zero updater checks and zero additional handoffs. When a later probe confirms the installer stopped, assert the intent clears, recovery is delivered once and retry becomes available. Also verify that reaching the target version clears the intent even with unknown liveness.

## 5. Acceptance (c) — progress copy for the quit → relaunch gap

The app cannot show UI while ShipIt runs. The copy therefore has three moments: before quit, on reopen during install, and on the next launch after it.

1. **Update-ready prompt (before quit)** — `apps/desktop/src/main/updates/native-notices.ts:16-21`:
   - current detail: `Tovu ${version} is downloaded. Restart now, or it installs when you quit Tovu.`
   - proposed: add one sentence, e.g. `Installing can take a few minutes and Tovu will be closed until it finishes.` Do not promise an automatic reopen unless Squirrel's relaunch is verified.
2. **Reopen during install (guard notice)**:
   - message: `Tovu is installing an update`
   - detail: `Tovu ${version} is being installed. This window will close so the install can finish. Open Tovu again in a few minutes.`
   - one button, `Quit Tovu` (no cancel); no "Restart to update" and no updater start.
3. **Install failed (confirmed handoff failure or installer stopped after expiry)**:
   - message: `The update to Tovu ${version} didn’t finish`
   - detail: `Tovu is still ${currentVersion}. Open Settings › Check for updates to try again, or reinstall from the release page if it keeps failing.`
   - include the recovery code from the shared controller.
4. **Optional post-install**: on the first launch where `appVersion >= version`, a brief `Updated to Tovu ${version}` notice (or nothing); with launch attribution recorded only if it can be independently established (F6).
5. **Unknown installer liveness**: say Tovu cannot yet confirm installation finished and ask the user to open it again later.
6. **Optional pre-quit system notification** (new `Notification` use; none exists today): `Installing Tovu ${version}… This can take a few minutes.` It persists in Notification Center after the app exits, which is the only way to speak during the gap. It is extra code and permission surface, so it should be weighed against 1.

The manual-check row (F4) should also keep a persistent "Downloading…"/"Installing…" state until the operation finishes; that is a Jini `@jini-ai/ui/app-version` change.

## 6. Acceptance (d) — what a live signed upgrade must measure

Every attempt gets an update ID (version + attempt) and links these records:

1. **Launch initiators.** For every Tovu launch: Dock click, Cmd+Tab/Finder, `open`, login item, or ShipIt relaunch; record argv, parent pid and whether the process was started by launchd/ShipIt. This is the item `development/open-bugs.md:57` explicitly asks for.
2. **Timeline per attempt**, from logs plus ShipIt's stderr: check request, download start/end, `update-downloaded`, prompt shown, Restart/Later answer, quit start, `quitAndInstall` call, app exit, ShipIt spawn (pid), install start, signature-verification start/end, bundle swap, cleanup, ShipIt exit, relaunch request, relaunch, **first usable window** (e.g. main window ready-to-show or first paint, not just process start).
3. **Reopen-during-install run (the bug)**: does a second Tovu process appear; does it check/download; does it call `quitAndInstall`; does ShipIt's pid change; does `-9` appear; how much install time is repeated; is the final install longer than an uninterrupted one; any bundle-swap-under-running-app symptoms.
4. **Reopen-during-install run (with the guard)**: reopened app shows the notice; no check/download; ShipIt pid unchanged; compare install duration against the uninterrupted baseline; the reopened app quits without a hand-off.
5. **Machine conditions**: idle vs busy disk, CPU time and disk reads/writes per ShipIt pid, archive file count (20,419) and bytes, free space, and the app/OS versions. Compare a first attempt with a retry, and Dec 5 (36s) with Dec 12 (7m04s, `development/open-bugs.md:31-40`).
6. **Signature/Gatekeeper evidence**: `codesign --verify` on the installed bundle, no Gatekeeper prompt, and the ShipIt log lines that show signed-resource verification happened before the swap. Every run must show verification was not skipped.
7. **Pass criteria**: restart confirmation → usable window in 2–3 minutes with the download already complete (`development/open-bugs.md:44`); zero lost attempts when the app is reopened during install; an actionable message when an install stops.

No export of the machine's local logs without consent and with personal paths removed (`development/open-bugs.md:29`).

## 7. Fix plan in small independent units

Ordered by dependency; each unit is independently shippable and testable. Jini units follow the "Jini First" rule (AGENTS.md): the lifecycle knowledge belongs in `@jini-ai/desktop-host`, Tovu keeps copy and thin wiring.

| Unit | Owner | Change | Tests | Depends on | Risk |
| --- | --- | --- | --- | --- | --- |
| U1 | Jini | Attempt-scoped claim, read and clear; version comparison and liveness probe via injected ports. | Exercise persistence through the section 4 regression cases. | — | Low; pure module. |
| U2 | Jini | Apply the section 4 transitions in the existing controller, including confirmed-failure rollback in `startInstall`. | Section 4 failure and slow-install cases, with the existing quit assertions retained. | U1 | Medium; touches the quit path. |
| U3 | Jini | Expose the shared outcome through `DesktopUpdater` before loading the updater for a manual check. | Verify the manual-check suppression and recovery behavior in section 4. | U2 | Low. |
| U4 | Tovu | Boot guard: a port (`installState`) read before `startUpdaterInBackground`; for installing or unknown liveness, show the matching notice and quit without starting the updater; on confirmed failure, show recovery and continue. | `apps/desktop/src/main/boot/boot-sequence.test.ts`: guard runs before updater start; updater not started when installing; continues after confirmed failure. `apps/desktop/src/main-updater-wiring.test.ts` for the entry wiring. | U2, U5 | Medium; boot order matters. |
| U5 | Tovu | Copy in `apps/desktop/src/main/updates/native-notices.ts`: the installing, pending and recovery notices, and the duration sentence in the ready prompt. | `apps/desktop/src/main/updates/native-notices.test.ts` for exact strings and button sets; no cancel button on the installing box. | — | Low. |
| U6 | Tovu | Guard the site-update hand-off (`site-update-host.ts:43`) with the same state through the shared controller when it is wired. | `apps/desktop/src/main/updates/site-update-host.test.ts`: refuses while installing or liveness is unknown. | U2 | Low now, matters later. |
| U7 | Jini | Manual-check UI keeps "Downloading…"/"Installing…" until done (F4). | Jini `app-version` hook tests. | U3 | Low. |
| U8 | Jini (optional) | Relaunch-after-install and/or post-install "Updated to X" notice (F6). | Controller tests for the relaunch flag; Tovu copy test. | U2 | Medium; macOS relaunch semantics need verification. |

Live verification (owner machine, outside CI): the measurement matrix in section 6 on a real signed upgrade, including one reopen during install. The fix should not be called done from unit tests alone.

## 8. What could not be verified in this checkout

- Whether ShipIt tolerates the app running during the install (decides "wait" vs "quit").
- Whether the app is relaunched automatically after install on macOS, and how that launch is identified.
- The exact ShipIt state files/locks on macOS that a guard could read to detect a live install (for the stale-note refinement).
- What caused the ShipIt service replacement. The timeline establishes replacement and leaves the signal source unresolved.
