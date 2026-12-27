# Browser server launchers

Copy the launcher files to the root of the ZIP staging directory. The payload
must include the built server, admin assets, runtime dependencies, and the
existing start script plus its environment loader. Place the matching Node
runtime at `runtime/bin/node` on macOS and Linux or `runtime/node.exe` on Windows.
Preserve the executable bits on Unix.

Extract the complete ZIP into a writable directory before launching. On macOS,
open **Start.command**. On Windows, open **Start.cmd**. On Linux, run
`./start.sh`. Open the URL printed by the server.

For release hand checks, extract into a directory whose name contains spaces,
launch from outside that directory, and verify that setup and admin load at the
printed local URL. Stop the server and check that its port closes. Record the
OS, architecture, and artifact digest. Configure download links after the
corresponding platform assets are available.
