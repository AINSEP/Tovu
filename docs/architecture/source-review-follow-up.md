# Source review follow-up

Reviewed the main-branch snapshot at `ffd9a13abf`. This pass covers desktop cache and speech bindings and the tooling path scanner.

| Surface | Evidence and disposition |
| --- | --- |
| Desktop cache maintenance | The desktop cache policy selects evidence by exact platform and Electron version. The evidence table is empty, so open and update maintenance receive an unknown verdict. The boot binding uses the partition pass's existing writer fence. Source review can confirm the wiring, and a packaged desktop probe is needed before enabling maintenance. |
| Desktop speech | The shell resolves the packaged helper under the user data directory and passes that location to the shared speech host. The admin voice port resolves the preload bridge and returns an unavailable capability in a plain browser. This establishes the binding, while macOS recognition permissions, helper startup and speech termination still need a packaged run. |
| Tooling path scanner | The scanner resolves relative imports from their containing file and recognized repository paths from the repository root. Its comment scanner explicitly excludes regular-expression parsing. A clean scan is evidence about the supported reference forms. Changes to generated commands and paths assembled at runtime still need execution checks. |

Remaining review windows include agent handles, content and design, test-only and refactor changes, stale settlement, the rest of desktop and speech, admin screen flows, themes and accessibility, outbound request defenses, deployment, coverage scripts and evals. Use the original review's commit ranges to identify those changes, then verify findings at current call sites before treating them as open.
