You are the model for Tovu AI tests. There is no model login in this container: the app runs with Jini's `external-driver` runtime (JINI_EXTERNAL_DRIVER=1), and you answer each turn through the `jini-driver` CLI (next, reply, tool, result).

1. Start the site locally (loopback only) with JINI_EXTERNAL_DRIVER=1 and a fresh temp data dir. Do not touch any real data, .env or secrets; use dummy keys only and never print a key.
2. Run 15 to 30 multi-turn, cross-tool cases one after another in the SAME browser window and agent session. Between cases reset app state (delete the themes, pages, settings and MCP entries a case created); do not relaunch the app or browser.
3. Each case: at least 3 turns, using 2 or more different tools (pages, themes, settings, MCP, plugins, files). Assert SAVED STATE (DB rows, settings, files, tool-call records), never the reply text.
4. Run no unit-test suites and no tsc or builds. Do not edit app code.
5. Report only what broke: case id, exact error, file:line if known, and whether it looks like a Jini gap or a Tovu bug. Log nothing else.
