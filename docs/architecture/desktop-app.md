# Desktop app

Electron runs the sites window, supervises local website processes and opens site admins. Start at [`apps/desktop/src/main/index.ts`](../../apps/desktop/src/main/index.ts). Paths below start at `apps/desktop/src/` unless marked otherwise.

## Which process owns the work?

| Layer | Responsibilities |
| --- | --- |
| Main | [`main/index.ts`](../../apps/desktop/src/main/index.ts) calls `bootDesktop` on Electron readiness. It supplies the windows, site backend and IPC handlers. In sites home mode [`main/boot/boot-sequence.ts`](../../apps/desktop/src/main/boot/boot-sequence.ts) registers site operations, discovery, resources, updates, chat and guest policy before opening the window. |
| Preload | [`preload/preload.mts`](../../apps/desktop/src/preload/preload.mts) exposes named methods via `contextBridge`. The frozen `tovuRunner` object maps actions to specific channels. Owner storage and telemetry have separate bridges. |
| Renderer | [`renderer/main.tsx`](../../apps/desktop/src/renderer/main.tsx) mounts the React app with Jini UI and chat providers. [`renderer/runner-api.ts`](../../apps/desktop/src/renderer/runner-api.ts) describes the browser-facing methods. [`renderer/App.tsx`](../../apps/desktop/src/renderer/App.tsx) composes the sites UI. |

**ADR difference.** Repository file [`ADS-memory/reports/architecture/ADR-052-tovu-runner-is-its-own-desktop-product.md`](../../ADS-memory/reports/architecture/ADR-052-tovu-runner-is-its-own-desktop-product.md) places Runner in a separate repository. The root [`package.json`](../../package.json) includes `apps/desktop` as a workspace. Its preload still exposes Runner names in [`preload/preload.mts`](../../apps/desktop/src/preload/preload.mts).

## Desktop automation and failure recording

The desktop app opens the DevTools protocol at `http://127.0.0.1:47623` by default. Agents can
read `/json/list` there and attach to the live window. If the port is busy, the app still opens.
Use `--remote-debugging-port=<port>` on the executable, or
`npm run desktop -- --remote-debugging-port=<port>` in a checkout, to override the port for that
launch. The endpoint listens on loopback.

Settings → **Desktop automation (next launch)** controls the default. The explicit flag takes
precedence for that launch. Assistants can read or change `desktopAutomation` with
`get_desktop_setting` and `set_desktop_setting`.

Installed copies keep masked failure records in local SQLite files for up to 60 days with a
32 MiB budget per file. Settings → **Keep local failure records (next launch)** controls collection,
and the same assistant tools accept `localFailureRecords`. The developer's explicit
`TOVU_AI_TRACE_PATH` still selects the development trace in local development.

A production server keeps the same masked, errors-only records in
`<site>/failure-records/errors.sqlite`. Set `TOVU_DESKTOP_FAILURE_RECORDS=0` to stop collecting them.

## Trace Start Site

1. [`renderer/runner-api.ts`](../../apps/desktop/src/renderer/runner-api.ts) types `startSite` as a request with an ID returning a site record. [`preload/preload.mts`](../../apps/desktop/src/preload/preload.mts) extracts that ID and invokes `SITE_IPC_CHANNELS.start`. The wire name is `runner:sites:start` in [`contracts/project.ts`](../../apps/desktop/src/contracts/project.ts).
2. [`project-ipc.ts`](../../apps/desktop/src/project-ipc.ts) checks the caller and dispatches to `startProject`. [`main/index.ts`](../../apps/desktop/src/main/index.ts) requires a top-level sender frame at the shell URL. [`main/boot/sites-home-sender.ts`](../../apps/desktop/src/main/boot/sites-home-sender.ts) also checks that the sender is a live window at that URL.
3. [`project-ipc.site-lifecycle.ts`](../../apps/desktop/src/project-ipc.site-lifecycle.ts) tracks per-site state, sleep and respawn. [`project-ipc.server.ts`](../../apps/desktop/src/project-ipc.server.ts) coordinates starts against other operations on that site. [`main/boot/site-backend.ts`](../../apps/desktop/src/main/boot/site-backend.ts) handles starting or attaching to a server and establishing the site partition's session.
4. For a child launch, [`tovu-server.ts`](../../apps/desktop/src/tovu-server.ts) builds the CLI command, parses readiness and separates any boot token from log output. [`desktop-auth.ts`](../../apps/desktop/src/desktop-auth.ts) handles loopback redemption. See [owner sign-in](security-and-auth.md). The preload unwraps desktop I/O replies before returning them to the renderer in [`preload/preload.mts`](../../apps/desktop/src/preload/preload.mts).

## Window boundaries

- The sites home window uses context isolation and disables Node integration. It explicitly sets `sandbox: false` for its native ESM preload and enables webviews. See [`main/windows/sites-home-window.ts`](../../apps/desktop/src/main/windows/sites-home-window.ts).
- A guest must have an admitted partition and a supervised source. The attach handler applies the host's speech preload. The tests in [`main/windows/sites-home-window.test.ts`](../../apps/desktop/src/main/windows/sites-home-window.test.ts) verify that the page cannot choose its own preload or turn on Node.
- The standalone admin uses Jini's guarded window factory in [`main/windows/app-window.ts`](../../apps/desktop/src/main/windows/app-window.ts). [`main/windows/app-window.test.ts`](../../apps/desktop/src/main/windows/app-window.test.ts) checks that this window is sandboxed, with context isolation and the speech preload. Debug the options for the specific window involved.

## Add an IPC operation

Define the channel and payload in [`contracts/project.ts`](../../apps/desktop/src/contracts/project.ts) for site operations. Add the handler behind the sender check in [`project-ipc.ts`](../../apps/desktop/src/project-ipc.ts). Expose one method in [`preload/preload.mts`](../../apps/desktop/src/preload/preload.mts) and type it in [`renderer/runner-api.ts`](../../apps/desktop/src/renderer/runner-api.ts). Check dispatch and the actual bridge in [`project-ipc-dispatch.test.ts`](../../apps/desktop/src/project-ipc-dispatch.test.ts) and [`preload/preload.test.ts`](../../apps/desktop/src/preload/preload.test.ts). For a standalone read, compare [`contracts/app-version.ts`](../../apps/desktop/src/contracts/app-version.ts) and [`app-version-ipc.ts`](../../apps/desktop/src/app-version-ipc.ts), which binds Jini's version bridge.

Packaged builds can prompt for agreement before launching any project or background service. To enable the prompt, the release owner supplies `desktop-terms.json` alongside the desktop package manifest before packaging. The file contains a non-empty `version` and the HTTPS `url` of that edition of the approved agreement. Keep the URL available to users who review the terms. The same desktop profile remembers the version and URL after an explicit Agree. A new edition prompts again. Quit closes the application before launch.

## Desktop release validation

The release owner evaluates the candidate as a prerelease before it is eligible for Latest. Use the same packaged artifact for the prerelease and for promotion. On the target desktop, use a disposable profile and record the candidate version and platform.

1. Create a site and open its admin. Open a second site and verify both are running concurrently.
2. Send a chat in each site. Switch between the two and verify that each response and conversation history stay with the site that started the run.
3. For a change to localhost addressing, repeat those checks on the new addresses. Also confirm that both sites still reopen after a desktop restart and that each saved bookmark reaches the intended site.
4. Record the outcomes and any blockers with the candidate. The owner can promote the same artifact after every applicable check passes.
