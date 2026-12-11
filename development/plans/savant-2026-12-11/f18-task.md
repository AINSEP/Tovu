Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: move the Tovu desktop app (apps/desktop) from Electron 43.8.6 to Electron 45.7.0 (owner order, 12-09)

Repo: AINSEP/Tovu. Fetch origin and base your work on origin/fix/jini-0715-wiring; your cloud checkout may be stale.

The long-context architect (Savant) refused to write the migration because it had no Electron docs. That was correct. You can read the real Electron 45 types and breaking-change notes (node_modules/electron after install, and the electron/electron releases or docs/breaking-changes.md). Use them. Savant's map of the Electron surface the app touches is below; check each item against the 43→45 breaking changes.

Do this:
1. Bump electron to 45.7.0 in apps/desktop/package.json and the lockfile. Keep electron-builder and the other native deps compatible.
2. For every breaking change that touches our surface, fix the code. Cover webview, session/cookies, protocol, preload/sandbox defaults, autoUpdater, and Node inside Electron (node:sqlite is the target DB driver; better-sqlite3 is a fallback only). Plain-language user messages, small functions, short why-comments, no shims.
3. Add or adjust tests where behaviour changed. Don't run the full suites (CI runs them). You may run typecheck/oxlint and the desktop unit tests you touched.
4. Final message: (1) every breaking change you checked: affects us yes/no, with evidence; (2) files changed; (3) risks for the reviewer and what only a packaged-app run can prove; (4) anything needed from Jini.

<savant-surface-map>
I can't do this one: the APIs in question are Electron's own, and Electron isn't in the supplied text. Every claim I'd have to make about "what changed or was removed between 43 and 45" (webview tag, `session`/cookie, `protocol`, preload/sandbox defaults, `autoUpdater`, Node inside Electron and `node:sqlite`) would be an invented API fact, and a migration diff built on guesses is worse than none. The only Electron version the text states is the current pin, `"electron": "43.8.6"` in `apps/desktop/package.json`.

What the text does support, and what I'd need:

**The Electron surface this app touches** (from the supplied files, to check each against Electron 45's breaking changes):
- **Windows/preload:** `BrowserWindow` with `webPreferences: { contextIsolation, nodeIntegration, sandbox, preload, webviewTag }` (`src/main/windows/sites-home-window.ts`, `src/main/windows/app-window.ts`); native-ESM preload in an unsandboxed renderer for sites home, sandboxed CJS speech preload for admin guests; `will-attach-webview` / `did-attach-webview`.
- **`<webview>` tag APIs:** `findInPage`/`stopFindInPage`/`found-in-page`, `canGoBack`/`goBack`, `reload`/`reloadIgnoringCache`/`loadURL`, `getZoomLevel`/`setZoomLevel`, `send`, `getURL`, `executeJavaScript`, navigation events, `hostWebContents` (`src/renderer/use-site-workspace.hooks.ts`, `use-find-in-page.hooks.ts`, `guest-recovery.hooks.ts`).
- **`session`:** `fromPartition`, `fetch`, `setPermissionRequestHandler`, `setPermissionCheckHandler`, `setCertificateVerifyProc`, `will-download`, `clearCache`, `clearCodeCaches`, `clearStorageData`, `closeAllConnections`, `webRequest.onBeforeRequest`, `cookies.flushStore`, `flushStorageData` (`src/desktop-capture.ts`, `src/main/boot/desktop-cache-policy.ts`, probe scripts).
- **Other main-process APIs:** `shell.openExternal` / `showItemInFolder` / `trashItem`, `dialog.*`, `net`, `nativeImage.toPNG`, `webUtils.getPathForFile`, `powerMonitor.on("resume")`, `crashReporter.start`/`setUploadToServer`, `app.commandLine.appendSwitch`, `app.getAppMetrics`, `app.dock`, `process.versions.electron`, `process.windowsStore`.
- **`electron-updater`'s `autoUpdater`** (`checkForUpdates`, `downloadUpdate`, `quitAndInstall`) in `src/main/updates/desktop-updater.ts` and `src/main/updates/site-update-host.ts`.
- **No `BrowserView` and no `protocol.*` registration** appear anywhere in the supplied files, so those two listed concerns have no code site here to migrate.

**Two internal things the upgrade must not silently carry over:**
- `src/main/boot/desktop-cache-policy.ts` documents that a GO verdict is invalidated by *any* Electron change (patch included), and its `PACKAGED_CACHE_EVIDENCE` is empty. So Electron 45 must not reuse any old probe evidence; `scripts/measure-partition-cache/electron-builder.probe.yml` and `main.ts`'s `PROBE_ELECTRON_VERSION` are pinned to `43.8.6` and would need a fresh packaged probe for 45.
- Several comments are version-specific and must be re-verified, not just renumbered: `src/main/index.ts` and `src/main/windows/sites-home-window.ts` ("Electron 43 supports native-ESM preload only unsandboxed"), `src/site-cache-trim.ts` ("Electron 43's `Session` exposes `getCacheSize()` but no per-partition setter"), and `scripts/stage-payload-lib.ts` ("Electron 43 has no postinstall").

**What I'd need to actually deliver the feature:** Electron 45's breaking-changes/release notes (or the installed `electron` typings for 45), electron-builder's compatibility notes for the Electron 45 / Node version inside it, and the `node:sqlite` availability in 45's bundled Node. With those I can produce the `package.json` pin change, every code change, and the tests.
</savant-surface-map>
