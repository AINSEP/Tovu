# Browser server launchers

## Build the archive

Build the server and both browser shells from a locked dependency installation
on the target OS and architecture. Use the same version of Node for building,
staging, and packaging. The packager takes an extracted Node distribution
directory that contains the executable and its license.

```sh
npm run build
npm --prefix apps/admin run build
npm --prefix apps/site-chat run build
node apps/desktop/scripts/stage-payload.ts --server-only
node development/scripts/package-browser-server.mjs "$NODE_DISTRIBUTION" "$OUTPUT_DIRECTORY"
```

The server-only stage checks the same dependency closure as the desktop package.
The packager writes `browser-server-<platform>-<arch>.zip` without overwriting an
existing archive. Run the commands separately for macOS, Windows and Linux so
each archive carries the native dependencies for its target.

## Run the archive

Extract the complete ZIP into a writable directory before launching. On macOS,
open **Start.command**. On Windows, open **Start.cmd**. On Linux, run
`./start.sh`. Open the URL printed by the server.

For release hand checks, extract into a directory whose name contains spaces,
launch from outside that directory, and verify that setup and admin load at the
printed local URL. Stop the server and check that its port closes. Record the
OS, architecture, and artifact digest. Configure download links after the
corresponding platform assets are available.
