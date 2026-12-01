<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: you are the AI-Dev-Shop REFACTOR agent doing an ANTI-OVER-ENGINEERING AUDIT (owner request 2026-11-30). REPORT ONLY: do NOT change any source, test, config, manifest or lockfile. Read /workspace/Jini/AI-Dev-Shop/agents/refactor/skills.md and the skills it lists that exist (refactor-patterns, coding-foundations, testable-design-patterns, function-quality-assessment, implementation-guardrails). Skip its Phase 0 Graphify gate (your scope is about 40 files; no graph tooling). The anti-over-engineering skill is not in this checkout, so it is inlined at the end of this prompt: follow it.

SCOPE (repo: /workspace/Tovu): EXACTLY these 37 production files. READ EVERY ONE IN FULL, top to bottom, before writing the report; the report must list each file once in a 'Files read' appendix with its line count.
- apps/website/src/server/runtime/composition/http-app/module-handles.ts
- apps/website/src/server/runtime/composition/http-app/mount-admin-data.ts
- apps/website/src/server/runtime/composition/http-app/mount-admin-features.ts
- apps/website/src/server/runtime/composition/http-app/mount-admin-system.ts
- apps/website/src/server/runtime/composition/http-app/mount-assistant.ts
- apps/website/src/server/runtime/composition/http-app/mount-core-content.ts
- apps/website/src/server/runtime/composition/http-app/mount-members-newsletter.ts
- apps/website/src/server/runtime/composition/http-app/mount-public-site.ts
- apps/website/src/server/runtime/composition/http-app/public-middleware.ts
- apps/website/src/server/runtime/composition/http-app/visitor-submit.ts
- apps/website/src/server/runtime/composition/import-database/repo.sqlite.ts
- apps/website/src/server/runtime/composition/memory-deps/create-route-deps-options.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/assemble.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/assistant-and-site.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/context.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/members-media-newsletter-forms.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/model-comments-plugins.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/publish-export.ts
- apps/website/src/server/runtime/composition/memory-deps/route-deps/trash-and-content.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/agent-plugins.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/comments.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/form-attachment-purge.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/identity-settings.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/member-secrets.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/memory-trash.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/nav-form-content-repos.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/origin-newsletter.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/publish-apply.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/publish-content-stores.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/repos.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/seo-sitemap.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/site-title-settings.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/taxonomy-trash-repos.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/trash-adapters-content.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/trash-adapters-forms-widgets.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/trash-adapters-taxonomy.ts
- apps/website/src/server/runtime/composition/memory-deps/slices/trash-adapters.ts
Also read whatever outside the scope you need to PROVE a finding (callers, registrations, the other repo), but only report findings whose code lives in the scope. The other repo is at /workspace/Jini.

FIND, with evidence:
1. Dead code: unused exports, unreachable branches, orphan files, flags/config nobody sets, retired paths still wired. Before calling anything dead, check config, flags, dynamic registration (tool/route/plugin registries, string keys), tests-only usage, and whether Jini (/workspace/Jini) already provides the same thing (Tovu should reuse Jini, not re-implement it).
2. Needless layers: pass-through wrappers, single-use indirection, factories/builders with one product, adapters that only rename, options nobody passes. NOT findings: required ports, hook props, thin adapters that the owner's "inject everything" rule requires, the (required, _optional = {}) pad, Jini-first boundaries.
3. Duplication: the same logic in two places (inside the scope, or Tovu re-implementing something Jini already has, or Jini packages duplicating each other). A 2-site clone is not automatically worth extracting; say why.
4. Speculative generality and over-built code: abstractions for a second consumer that does not exist, generic machinery used once, heavy configurability, oversized modules doing several jobs.
5. Simpler designs: where a materially simpler implementation keeps the same behaviour.

NEVER propose trading away correctness, validation, fail-fast behaviour, security, accessibility, data-loss prevention or test evidence for fewer lines.

OUTPUT: write ONE markdown report at /workspace/Tovu/ADS-memory/reports/over-engineering/2026-11-30/oe42d.md containing:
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
Tovu code that re-implements something Jini already has: list it (kind duplicate) with the Jini path.
Look hardest for the BIG things: whole parallel implementations, unused features/modules, files doing several jobs, generic machinery with one user. Then the small ones.
End the summary with: total PROVEN LOC, total CANDIDATE LOC, number of findings in each.
Then: cd /workspace/Tovu && git checkout -b audit/oe42d && git add ADS-memory/reports/over-engineering/2026-11-30/oe42d.md && git commit -m "docs(audit): over-engineering audit oe42d (report only)" && git push origin audit/oe42d . Never push to main; never force. Commit nothing else.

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
