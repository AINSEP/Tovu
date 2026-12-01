<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: you are the AI-Dev-Shop REFACTOR agent doing an ANTI-OVER-ENGINEERING AUDIT (owner request 2026-11-30). REPORT ONLY: do NOT change any source, test, config, manifest or lockfile. Read /workspace/Jini/AI-Dev-Shop/agents/refactor/skills.md and the skills it lists that exist (refactor-patterns, coding-foundations, testable-design-patterns, function-quality-assessment, implementation-guardrails). Skip its Phase 0 Graphify gate (your scope is about 40 files; no graph tooling). The anti-over-engineering skill is not in this checkout, so it is inlined at the end of this prompt: follow it.

SCOPE (repo: /workspace/__REPO__): EXACTLY these __N__ production files. READ EVERY ONE IN FULL, top to bottom, before writing the report; the report must list each file once in a 'Files read' appendix with its line count.
__SCOPE__
Also read whatever outside the scope you need to PROVE a finding (callers, registrations, the other repo), but only report findings whose code lives in the scope. The other repo is at /workspace/__OTHER__.

FIRST, sync and load the DUPLICATE + DEAD-CODE INDEX (built 2026-11-30 at Jini 5ba32bed7 / Tovu 0658e341ba; line numbers may have drifted, verify against the checkout):
  cd /workspace/Jini && git fetch origin main && git checkout --detach origin/main
  cd /workspace/Tovu && git fetch origin main audit/index && git checkout --detach origin/main
  mkdir -p /tmp/idx && for f in clones.md fn-dupes.md types-dupes.md knip.md knip-jini.json knip-tovu.json functions.tsv types.tsv; do git -C /workspace/Tovu show origin/audit/index:ADS-memory/reports/over-engineering/index/$f > /tmp/idx/$f; done
USE IT:
  a) For EACH of your files, grep its path in /tmp/idx/clones.md, fn-dupes.md, types-dupes.md and the knip json for your repo. EVERY hit must appear in your report, either as a finding or under "Checked and kept" with the reason. Index hits do not count as proven until you have checked them in the code.
  b) Before calling any function or type unique, and before proposing to extract a shared helper, grep /tmp/idx/functions.tsv and types.tsv (both repos) for the same name, similar names and the same normalizedBodyHash/shape hash. Name the existing copy if there is one: "Jini already has X at path" beats writing a new helper.
  c) Also look for what the index cannot see: the same JOB done by differently written code (two retry loops, two slug/ID makers, two validators for one shape).

FIND, with evidence:
1. Dead code: unused exports, unreachable branches, orphan files, flags/config nobody sets, retired paths still wired. Before calling anything dead, check config, flags, dynamic registration (tool/route/plugin registries, string keys), tests-only usage, and published consumers (Jini is published; Tovu consumes it via @jini-ai/*; check /workspace/Tovu for Jini exports).
2. Needless layers: pass-through wrappers, single-use indirection, factories/builders with one product, adapters that only rename, options nobody passes. NOT findings: required ports, hook props, thin adapters that the owner's "inject everything" rule requires, the (required, _optional = {}) pad, Jini-first boundaries.
3. Duplication: the same logic in two places (inside the scope, or Tovu re-implementing something Jini already has, or Jini packages duplicating each other). A 2-site clone is not automatically worth extracting; say why.
4. Speculative generality and over-built code: abstractions for a second consumer that does not exist, generic machinery used once, heavy configurability, oversized modules doing several jobs.
5. Simpler designs: where a materially simpler implementation keeps the same behaviour.

NEVER propose trading away correctness, validation, fail-fast behaviour, security, accessibility, data-loss prevention or test evidence for fewer lines.

OUTPUT: write ONE markdown report at /workspace/Tovu/ADS-memory/reports/over-engineering/2026-11-30/__ID__.md containing:
- a one-paragraph summary (scope, files read, total estimated production LOC removable);
- a ranked findings table: id | file(s):lines | kind (dead/layer/duplicate/speculative/simpler) | evidence that it is safe (what you checked) | proposed cut or simplification | est. production LOC removed | risk (low/med/high) | needs owner decision? (yes + the question, or no);
- "Checked and kept": things that look over-built but are required by owner rules or real consumers (one line each);
- "Not verified": anything you could not prove.
Rank by (LOC saved x confidence) / risk. Be concrete: exact paths, line ranges, the callers you checked. No vague advice.
LIST EVERY CANDIDATE. There is NO cap on findings and NO minimum size. Split the table into two sections:
  A. PROVEN: you checked config, flags, dynamic registration, string keys and consumers, and the cut is safe.
  B. CANDIDATE: looks over-built/dead/duplicated but you could not fully prove it; say exactly which check is missing. Do NOT drop a candidate because it is unproven.
Every finding MUST have an estimated production LOC removed (net, after any replacement code). This audit overrides the inlined skill's "do not invent savings for audit-only work" line: estimates are required here, labelled as estimates.
Every finding also gets ONE plain-English sentence (no jargon) saying what it is and why it can go.
__UNUSED_RULE__
Look hardest for the BIG things: whole parallel implementations, unused features/modules, files doing several jobs, generic machinery with one user. Then the small ones.
End the summary with: total PROVEN LOC, total CANDIDATE LOC, number of findings in each.
Then: cd /workspace/Tovu && git checkout -B audit/__ID__ origin/main && git add ADS-memory/reports/over-engineering/2026-11-30/__ID__.md && git commit -m "docs(audit): over-engineering audit __ID__ (report only)" && git push origin audit/__ID__ . Never push to main; never force. Commit nothing else.

--- INLINED: AI-Dev-Shop anti-over-engineering skill (v1.1.0) ---
# Anti-Over-Engineering

## Choose the smallest complete change

Use [Implementation Guardrails — Before You Write](../implementation-guardrails/SKILL.md#before-you-write) as the only decision ladder. Reuse its `Reuse` evidence. Do not run a second search or create a second checklist.

In the existing plan or handoff, name what must move together: affected callers, public contracts, tests, fixtures, config, and exports. Follow the real flow, including external consumers when the contract is published. Keep unrelated cleanup out of the task. For bug fixes, use [Systematic Debugging](../systematic-debugging/SKILL.md) and fix the shared cause once.

## Keep the governing constraints

For Tovu and Jini, inject everything, pass all hooks as props, keep the `(required, _optional = {})` pad where applicable, keep functions at 50 lines or fewer and complexity at 10 or less, write tests first, and add no re-export shells. Split by responsibility rather than creating forwarding helpers to meet a cap. Respect Jini First and existing ownership. A required port, hook prop, or thin adapter is not speculative just because it has one implementation.

Use [Coding Foundations](../coding-foundations/SKILL.md), [Testable Design Patterns](../testable-design-patterns/SKILL.md), and [Test Design](../test-design/SKILL.md) for the governing checks. Do not trade away correctness, trust-boundary validation, fail-fast behavior, data-loss prevention, security, accessibility, or required test evidence for a smaller diff. Keep validation and error behavior when moving code.

## Prove a cut before making it

Use [Refactor Patterns](../refactor-patterns/SKILL.md) for removal and [Code Inspection](../code-inspection/SKILL.md) for findings and disposition. Before calling a path dead, check config, flags, dynamic registration, string references, and published consumers as applicable. Name the concrete smaller alternative and the behavior it preserves, or give evidence that the behavior is retired. Remove only superseded wiring and artifacts. Preserve certified coverage for behavior that remains. If retirement or contract breakage needs an owner decision, report it without making the cut.

When an allowed simplification has a real ceiling, record `shortcut: <limit>; revisit when <observable trigger>` at the relevant code or in the existing handoff. Do not add speculative machinery or a separate ledger.

## Report the result

For a real production diff, report `Production LOC: +A / -D (net N)` against the task's comparison base. Use `git diff --numstat` or equivalent, including new files in the task diff. Exclude tests, docs, generated files, and vendored code. Report cross-repo moves on both sides. If net lines rose, say what requirement or fix needed them. LOC is evidence, not a budget or a finding severity. Do not invent a baseline or savings for plan-only or audit-only work.

In the existing handoff or review, name any material omission, check not run, or remaining risk. Use the normal reporting format.
