# Initial Semgrep triage

Semgrep 1.180.0 passed all six custom rule tests in each checkout. The
configured scans stopped while downloading registry rule packs. The network
proxy returned HTTP 403. The results below cover the checked-in rules only.

| Checkout | Revision | Files scanned | Matches | Diagnostics |
| --- | --- | ---: | ---: | --- |
| Host | `ffd9a13abf` | 7,821 | 5,875 | 90 partial parses, 7 timeouts, 3 syntax errors |
| Companion | `5ba32bed7` | 14,326 | 2,102 | 201 partial parses, 3 timeouts, 2 syntax errors |

The host scan flagged 5,136 HTTP calls in test and test-support code.
These dominate the baseline and should be reviewed separately from server
traffic. Application-side matches include local desktop and daemon traffic
and a deployment transport adapter. Those calls require boundary review
before changing their transports. The provider-message rule also matched
local screen-input validation and a typed storage refusal. Two other matches
overlap with the logging rule and are confirmed application error logging
sites. Route those through the existing diagnostic reporter in a separate
change so user-facing failure behavior stays consistent.

The TypeScript cast and component-signature rules are code-quality findings.
The credential fixture rule matches by syntax. Its counts require manual
review before drawing conclusions about fixture contents. Match counts are
triage inputs, and parser diagnostics and timeouts make coverage incomplete.

The companion baseline contains 756 credential-fixture matches, 542
test and test-support HTTP matches, and 347 test cast matches. Samples of
the remaining diagnostic matches occur in browser examples, deployment
adapters, and development tooling. Review the delivery surface for each
before classifying it as an API response issue. The rule tests passed
independently of the scan diagnostics.
